import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Base64;

// NC Cloud's signature format uses the JDK provider for the public-key salt.
// Only needed when enrolling an application, not for individual queries.
class NccSalt {
    public static void main(String[] args) throws Exception {
        byte[] publicKey = System.in.readAllBytes();
        SecureRandom random = SecureRandom.getInstance("SHA1PRNG");
        random.setSeed(publicKey);
        byte[] salt = new byte[16];
        random.nextBytes(salt);
        System.out.print(Base64.getEncoder().encodeToString(salt));
    }
}
