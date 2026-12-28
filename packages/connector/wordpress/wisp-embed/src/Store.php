<?php

namespace Wisp\Embed;

/** The tables and options of the extension. Removing the extension removes all of them. */
final class Store
{
    private const OPTIONS = ['wispConnection', 'wispPending', 'wispVersion', 'wispLeaving', 'wispWelcome', 'wispActions'];
    private const TABLES = ['wispProposals', 'wispLog', 'wispRequests', 'wispMessages', 'wispRates', 'wispPrices'];

    public static function table(string $name): string
    {
        global $wpdb;
        return $wpdb->prefix . $name;
    }

    public static function install(): void
    {
        global $wpdb;
        $collation = $wpdb->get_charset_collate();
        $tables = [
            'wispProposals' => 'proposalID char(36) PRIMARY KEY, tool varchar(64) NOT NULL, arguments longtext NOT NULL, card longtext NOT NULL, fingerprint char(64) NOT NULL, state varchar(16) NOT NULL, summary text, entryID char(36), createdAt datetime NOT NULL',
            'wispLog' => 'entryID char(36) PRIMARY KEY, position bigint NOT NULL AUTO_INCREMENT UNIQUE, createdAt datetime NOT NULL, staffName varchar(200) NOT NULL, tool varchar(64) NOT NULL, title text NOT NULL, changes longtext NOT NULL, inverse longtext, undone tinyint NOT NULL DEFAULT 0',
            'wispRequests' => 'requestID char(36) PRIMARY KEY, productID bigint NOT NULL, contact varchar(200) NOT NULL, digest char(64) NOT NULL, openKey char(64) UNIQUE, state varchar(16) NOT NULL, createdAt datetime NOT NULL, choice varchar(60) NOT NULL DEFAULT "", locale varchar(8) NOT NULL DEFAULT "", KEY waiting (state, productID)',
            'wispMessages' => 'messageID char(36) PRIMARY KEY, productID bigint NOT NULL, body longtext NOT NULL, recipients int NOT NULL, state varchar(16) NOT NULL, claimedAt datetime, createdAt datetime NOT NULL, price decimal(19,4), kind varchar(8) NOT NULL DEFAULT "back"',
            'wispRates' => 'rateKey char(40) PRIMARY KEY, count int NOT NULL, minute bigint NOT NULL',
            'wispPrices' => 'position bigint NOT NULL AUTO_INCREMENT PRIMARY KEY, productID bigint NOT NULL, price decimal(19,4) NOT NULL, createdAt datetime NOT NULL, KEY product (productID, position)',
        ];
        foreach ($tables as $name => $columns) {
            $wpdb->query('CREATE TABLE IF NOT EXISTS ' . self::table($name) . " ($columns) ENGINE=InnoDB $collation");
        }
        foreach (['wispMessages' => ['price' => 'decimal(19,4)', 'kind' => 'varchar(8) NOT NULL DEFAULT "back"'], 'wispRequests' => ['choice' => 'varchar(60) NOT NULL DEFAULT ""', 'locale' => 'varchar(8) NOT NULL DEFAULT ""']] as $name => $added) {
            $table = self::table($name);
            foreach ($added as $column => $type) {
                if (!$wpdb->get_var("SHOW COLUMNS FROM $table LIKE '$column'")) {
                    $wpdb->query("ALTER TABLE $table ADD $column $type");
                }
            }
        }
        if (Site::isShop()) {
            Prices::start();
        }
        update_option('wispVersion', VERSION);
    }

    /** Adds what a new version of the extension stores, on the first page after the update. */
    public static function upgrade(): void
    {
        if (get_option('wispVersion') !== VERSION) {
            self::install();
        }
    }

    public static function remove(): void
    {
        global $wpdb;
        foreach (self::TABLES as $name) {
            $wpdb->query('DROP TABLE IF EXISTS ' . self::table($name));
        }
        foreach (self::OPTIONS as $option) {
            delete_option($option);
        }
        $wpdb->query("DELETE FROM $wpdb->options WHERE option_name LIKE '\\_transient\\_wisp%' OR option_name LIKE '\\_transient\\_timeout\\_wisp%'");
    }

    /** Stops when a query failed: WordPress only answers false, and the change around it must not go on. */
    public static function must(int|bool|null $written): int|bool
    {
        global $wpdb;
        if ($written === false || $written === null) {
            throw new \RuntimeException("The database refused a change: $wpdb->last_error");
        }
        return $written;
    }

    /** Runs work in one transaction: either all of it is stored, or none. */
    public static function together(callable $work): mixed
    {
        global $wpdb;
        self::must($wpdb->query('START TRANSACTION'));
        try {
            $result = $work();
            self::must($wpdb->query('COMMIT'));
            return $result;
        } catch (\Throwable $error) {
            $wpdb->query('ROLLBACK');
            wp_cache_flush();
            throw $error;
        }
    }

    public static function row(string $table, string $key, string $value, bool $lock = false): ?array
    {
        global $wpdb;
        $suffix = '';
        if ($lock) {
            $suffix = ' FOR UPDATE';
        }
        return $wpdb->get_row($wpdb->prepare('SELECT * FROM ' . self::table($table) . " WHERE $key = %s$suffix", $value), ARRAY_A);
    }

    public static function now(): string
    {
        return gmdate('Y-m-d H:i:s');
    }
}
