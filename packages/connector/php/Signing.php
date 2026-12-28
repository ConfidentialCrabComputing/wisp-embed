<?php

namespace Wisp\Embed;

/*
 * The keys of a back office. The signing key is made here and only its
 * public half leaves. At rest it is sealed with a key that the platform
 * derives from its own secrets, so that a copy of the database is not
 * enough to sign.
 */
final class Signing
{
    private const PASS_SECONDS = 60;
    private const PASS_PURPOSE = 'wisp-embed/staff-pass/v1';
    /** What the Console gives back when it connected a site. */
    public const IDENTIFIERS = ['installationID', 'staffAssistantID', 'keyID'];

    public static function base64URL(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    public static function state(): string
    {
        return self::base64URL(random_bytes(32));
    }

    /** @return array{secret: string, publicKey: string} A new key: its secret half sealed, its public half as the Console reads it. */
    public static function newKey(string $sealingKey): array
    {
        $pair = sodium_crypto_sign_keypair();
        return ['secret' => self::seal(sodium_crypto_sign_secretkey($pair), $sealingKey), 'publicKey' => self::base64URL(sodium_crypto_sign_publickey($pair))];
    }

    private static function seal(string $secret, string $sealingKey): string
    {
        $nonce = random_bytes(SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        return base64_encode($nonce . sodium_crypto_secretbox($secret, $nonce, $sealingKey));
    }

    private static function open(string $sealed, string $sealingKey): string
    {
        $bytes = (string) base64_decode($sealed, true);
        if (strlen($bytes) <= SODIUM_CRYPTO_SECRETBOX_NONCEBYTES) {
            return '';
        }
        $nonce = substr($bytes, 0, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        return (string) sodium_crypto_secretbox_open(substr($bytes, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES), $nonce, $sealingKey);
    }

    /** The address of a screen of the Console that is asked for something. */
    public static function address(string $console, string $screen, array $request): string
    {
        return "$console/$screen?request=" . self::base64URL((string) json_encode($request, JSON_UNESCAPED_SLASHES));
    }

    /** Signs a pass that names one signed-in person for the staff Assistant. The browser trades it once, within a minute. */
    public static function staffPass(array $connection, string $person, string $sealingKey): string
    {
        $secret = self::open($connection['secret'], $sealingKey);
        if ($secret === '') {
            throw new Refusal('notConnected');
        }
        $now = time();
        $name = 'staff-' . substr(hash_hmac('sha256', $person, $sealingKey), 0, 32);
        return self::sign(['v' => 1, 'passID' => self::state(), 'keyID' => $connection['keyID'], 'assistantID' => $connection['staffAssistantID'], 'endUserID' => $name, 'issuedAt' => $now, 'expiresAt' => $now + self::PASS_SECONDS], $secret);
    }

    public static function sign(array $pass, string $secret): string
    {
        $payload = self::base64URL(json_encode($pass, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR));
        return "wsp_$payload." . self::base64URL(sodium_crypto_sign_detached(self::PASS_PURPOSE . ".$payload", $secret));
    }
}
