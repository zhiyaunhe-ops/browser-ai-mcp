//! One stdio lifetime, one Windows pipe. No requests are parsed or replayed.
use std::os::windows::io::AsRawHandle;
use std::{env, io, process::Stdio, time::Duration};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::process::Command;
use tokio::time::{sleep, timeout};
use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE};

async fn connect() -> io::Result<NamedPipeClient> {
    let mut args = env::args_os().skip(1);
    let node = args.next().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected node.exe and src/stdio-setup.js",
        )
    })?;
    // A setup process can start a detached host. Do not let it keep the
    // original MCP pipes alive after this client disconnects.
    for handle in [
        io::stdin().as_raw_handle(),
        io::stdout().as_raw_handle(),
        io::stderr().as_raw_handle(),
    ] {
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            continue;
        }
        // SAFETY: the standard handles stay open for the process lifetime.
        if unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) } == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    let mut setup = Command::new(node)
        .args(args)
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    // Forward diagnostics without passing the client stderr pipe to the host.
    let mut diagnostics = setup.stderr.take().unwrap();
    tokio::spawn(async move {
        let _ = tokio::io::copy(&mut diagnostics, &mut tokio::io::stderr()).await;
    });
    let mut input = setup.stdin.take().unwrap();
    let mut output = BufReader::new(setup.stdout.take().unwrap());
    let mut name = String::new();
    output.read_line(&mut name).await?;
    let name = name.trim_end();
    if !name.starts_with(r"\\.\pipe\browser-ai-") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "missing resident endpoint",
        ));
    }
    let mut pipe = loop {
        match ClientOptions::new().open(name) {
            Ok(pipe) => break pipe,
            Err(e) if e.raw_os_error() == Some(231) => sleep(Duration::from_millis(20)).await,
            Err(e) => return Err(e),
        }
    };

    // Leave registration and mutual authentication in the JS implementation.
    // Never read MCP input until it has verified the host response and exited.
    let mut frame = [0; 32];
    pipe.read_exact(&mut frame).await?;
    input.write_all(&frame).await?;
    let mut header = [0; 67];
    output.read_exact(&mut header).await?;
    let mut body = vec![0; u16::from_le_bytes([header[33], header[34]]) as usize];
    output.read_exact(&mut body).await?;
    pipe.write_all(&header).await?;
    pipe.write_all(&body).await?;
    pipe.read_exact(&mut frame).await?;
    input.write_all(&frame).await?;
    drop(input);
    if !setup.wait().await?.success() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "registration failed",
        ));
    }
    Ok(pipe)
}

async fn forward() -> io::Result<()> {
    let pipe = timeout(Duration::from_secs(65), connect()).await??;
    let (mut reader, mut writer) = tokio::io::split(pipe);
    let mut input = tokio::io::stdin();
    let mut output = tokio::io::stdout();
    tokio::select! {
        result = tokio::io::copy(&mut input, &mut writer) => {
            result?;
            writer.flush().await
        }
        result = tokio::io::copy(&mut reader, &mut output) => {
            result?;
            output.flush().await?;
            Err(io::Error::new(io::ErrorKind::UnexpectedEof, "resident disconnected"))
        }
    }
}

fn main() -> io::Result<()> {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let result = rt.block_on(forward());
    // A blocked console read cannot be cancelled when the host goes away.
    rt.shutdown_background();
    result
}
