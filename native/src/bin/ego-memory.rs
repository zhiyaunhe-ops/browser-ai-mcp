//! One read-only snapshot of Ego's process family. Never open browser profiles
//! or assume a renderer is dedicated to a single agent or page.
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::Foundation::{ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::*;
use windows_sys::Win32::System::ProcessStatus::{
    K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX2,
};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

fn sample(pid: u32) -> Option<PROCESS_MEMORY_COUNTERS_EX2> {
    // SAFETY: the process handle is owned until the synchronous call returns.
    // EX2 extends the base structure and cb is the actual allocated size.
    unsafe {
        let raw = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if raw.is_null() {
            return None;
        }
        let process = OwnedHandle::from_raw_handle(raw);
        let mut counters = PROCESS_MEMORY_COUNTERS_EX2::default();
        counters.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32;
        counters.PrivateWorkingSetSize = usize::MAX;
        if K32GetProcessMemoryInfo(
            process.as_raw_handle(),
            (&raw mut counters).cast(),
            counters.cb,
        ) == 0
            || counters.PrivateWorkingSetSize == usize::MAX
        {
            return None;
        }
        Some(counters)
    }
}

fn main() -> io::Result<()> {
    let mut rows = vec![];
    let mut unavailable = 0;
    let mut resident = 0u64;
    let mut commit = 0u64;
    // SAFETY: the snapshot is closed once and the entry is valid for each call.
    unsafe {
        let raw = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if raw == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = OwnedHandle::from_raw_handle(raw);
        let mut item = PROCESSENTRY32W::default();
        item.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot.as_raw_handle(), &mut item);
        while more != 0 {
            if item.szExeFile[7] == 0
                && String::from_utf16_lossy(&item.szExeFile[..7]).eq_ignore_ascii_case("ego.exe")
            {
                if let Some(m) = sample(item.th32ProcessID) {
                    resident += m.PrivateWorkingSetSize as u64;
                    commit += m.PrivateUsage as u64;
                    rows.push((m.PrivateWorkingSetSize, item.th32ProcessID));
                } else {
                    unavailable += 1
                }
            }
            more = Process32NextW(snapshot.as_raw_handle(), &mut item);
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(ERROR_NO_MORE_FILES as i32) {
            return Err(error);
        }
    }
    rows.sort_unstable_by(|a, b| b.cmp(a));
    let largest = rows
        .iter()
        .take(5)
        .map(|(bytes, pid)| format!(r#"{{"pid":{pid},"privateWorkingSetBytes":{bytes}}}"#))
        .collect::<Vec<_>>()
        .join(",");
    println!(
        r#"{{"sampled":{},"unavailable":{unavailable},"privateWorkingSetBytes":{resident},"privateCommitBytes":{commit},"largest":[{largest}]}}"#,
        rows.len()
    );
    Ok(())
}
