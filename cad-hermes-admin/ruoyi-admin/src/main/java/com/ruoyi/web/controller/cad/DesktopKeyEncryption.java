package com.ruoyi.web.controller.cad;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** Protects the administrator-viewable copy of each activation code at rest. */
@Component
public class DesktopKeyEncryption
{
    private static final int NONCE_BYTES = 12;
    private static final int TAG_BITS = 128;
    private final SecureRandom random = new SecureRandom();
    private final SecretKeySpec key;

    public DesktopKeyEncryption(@Value("${cad.desktop.key-encryption-secret:${token.secret}}") String secret)
    {
        if (secret.isBlank())
        {
            throw new IllegalArgumentException("桌面授权码加密密钥不能为空");
        }
        try
        {
            byte[] material = ("cad-desktop-key-v1\0" + secret).getBytes(StandardCharsets.UTF_8);
            key = new SecretKeySpec(MessageDigest.getInstance("SHA-256").digest(material), "AES");
        }
        catch (NoSuchAlgorithmException exception)
        {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }

    byte[] encrypt(String secret, String digest)
    {
        byte[] nonce = new byte[NONCE_BYTES];
        random.nextBytes(nonce);
        byte[] ciphertext = transform(Cipher.ENCRYPT_MODE, nonce, digest, secret.getBytes(StandardCharsets.US_ASCII));
        return ByteBuffer.allocate(nonce.length + ciphertext.length).put(nonce).put(ciphertext).array();
    }

    String decrypt(byte[] stored, String digest)
    {
        ByteBuffer buffer = ByteBuffer.wrap(stored);
        byte[] nonce = new byte[NONCE_BYTES];
        buffer.get(nonce);
        byte[] ciphertext = new byte[buffer.remaining()];
        buffer.get(ciphertext);
        return new String(transform(Cipher.DECRYPT_MODE, nonce, digest, ciphertext), StandardCharsets.US_ASCII);
    }

    private byte[] transform(int mode, byte[] nonce, String digest, byte[] value)
    {
        try
        {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(mode, key, new GCMParameterSpec(TAG_BITS, nonce));
            cipher.updateAAD(digest.getBytes(StandardCharsets.US_ASCII));
            return cipher.doFinal(value);
        }
        catch (GeneralSecurityException exception)
        {
            throw new IllegalStateException("无法处理激活码，请检查后台加密密钥配置", exception);
        }
    }
}
