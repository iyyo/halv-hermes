package com.ruoyi.web.controller.cad;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;
import java.time.LocalDateTime;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/** Verifies desktop credentials by digest and stores an encrypted copy for administrators. */
@Service
public class DesktopKeys
{
    private final JdbcTemplate jdbc;
    private final DesktopKeyEncryption encryption;
    private final SecureRandom random = new SecureRandom();

    public DesktopKeys(JdbcTemplate jdbc, DesktopKeyEncryption encryption)
    {
        this.jdbc = jdbc;
        this.encryption = encryption;
    }

    public record KeyInfo(long id, String label, String userName, LocalDateTime expiresAt, String deviceFingerprint, boolean revoked) { }

    public record KeyCode(String key) { }

    public Optional<KeyCode> findCode(long id)
    {
        return jdbc.query("select key_digest, encrypted_key from cad_desktop_key where id = ?", (row, index) -> {
            byte[] stored = row.getBytes("encrypted_key");
            return new KeyCode(stored == null ? null : encryption.decrypt(stored, row.getString("key_digest")));
        }, id).stream().findFirst();
    }

    public List<KeyInfo> list()
    {
        return jdbc.query("select k.id, k.label, u.user_name, k.expires_at, k.device_fingerprint, k.revoked "
                + "from cad_desktop_key k left join sys_user u on u.user_id = k.user_id order by k.id desc",
            (row, number) -> new KeyInfo(row.getLong("id"), row.getString("label"), row.getString("user_name"),
                row.getTimestamp("expires_at") == null ? null : row.getTimestamp("expires_at").toLocalDateTime(),
                row.getString("device_fingerprint"), row.getBoolean("revoked")));
    }

    public String issue(long userId, String label, Integer years)
    {
        if (jdbc.queryForObject("select count(*) from sys_user where user_id = ? and status = '0'", Integer.class, userId) != 1)
        {
            throw new IllegalArgumentException("请选择有效用户");
        }
        if (years != null && (years < 1 || years > 100))
        {
            throw new IllegalArgumentException("授权年限须为 1 至 100 年，永久授权请留空");
        }
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String secret = "cad_" + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        LocalDateTime expiresAt = years == null ? null : LocalDateTime.now().plusYears(years);
        String digest = digest(secret);
        jdbc.update("insert into cad_desktop_key(user_id, label, key_digest, expires_at, encrypted_key) values (?, ?, ?, ?, ?)",
            userId, label.strip(), digest, expiresAt, encryption.encrypt(secret, digest));
        return secret;
    }

    public boolean updateLabel(long id, String label)
    {
        return jdbc.update("update cad_desktop_key set label = ? where id = ?", label.strip(), id) == 1;
    }

    public boolean revoke(long id)
    {
        return jdbc.update("update cad_desktop_key set revoked = true where id = ? and revoked = false", id) == 1;
    }

    public boolean delete(long id)
    {
        return jdbc.update("delete from cad_desktop_key where id = ?", id) == 1;
    }

    public boolean activate(String secret, String deviceFingerprint)
    {
        if (!validCredential(secret, deviceFingerprint))
        {
            return false;
        }
        jdbc.update("update cad_desktop_key set device_fingerprint = ? "
            + "where key_digest = ? and revoked = false and (expires_at is null or expires_at > current_timestamp) "
            + "and device_fingerprint is null", deviceFingerprint, digest(secret));
        return accepts(secret, deviceFingerprint);
    }

    public boolean accepts(String secret, String deviceFingerprint)
    {
        if (!validCredential(secret, deviceFingerprint)) return false;
        return jdbc.queryForObject("select count(*) from cad_desktop_key where key_digest = ? "
            + "and device_fingerprint = ? and revoked = false and (expires_at is null or expires_at > current_timestamp)",
            Integer.class, digest(secret), deviceFingerprint) == 1;
    }

    Long authorizedUser(String secret, String deviceFingerprint)
    {
        if (!validCredential(secret, deviceFingerprint))
        {
            return null;
        }
        return jdbc.queryForList("select coalesce(user_id, 0) from cad_desktop_key where key_digest = ? "
            + "and device_fingerprint = ? and revoked = false and (expires_at is null or expires_at > current_timestamp)",
            Long.class, digest(secret), deviceFingerprint).stream().findFirst().orElse(null);
    }

    private static boolean validCredential(String secret, String deviceFingerprint)
    {
        return secret != null && secret.matches("cad_[A-Za-z0-9_-]{43}")
            && deviceFingerprint != null && deviceFingerprint.matches("[a-f0-9]{64}");
    }

    static String digest(String secret)
    {
        try
        {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(secret.getBytes(StandardCharsets.US_ASCII)));
        }
        catch (NoSuchAlgorithmException exception)
        {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }
}
