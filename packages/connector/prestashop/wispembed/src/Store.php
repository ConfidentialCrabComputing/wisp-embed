<?php

namespace Wisp\Embed;

use Configuration;
use Db;

/** What the module keeps: two tables and a few settings. */
final class Store
{
    private const TABLES = [
        'wisp_proposals' => 'proposalID char(36) PRIMARY KEY, tool varchar(64) NOT NULL, arguments longtext NOT NULL, card longtext NOT NULL, fingerprint char(64) NOT NULL, state varchar(16) NOT NULL, summary text, entryID char(36), createdAt datetime NOT NULL',
        'wisp_log' => 'entryID char(36) PRIMARY KEY, position bigint NOT NULL AUTO_INCREMENT UNIQUE, createdAt datetime NOT NULL, staffName varchar(200) NOT NULL, title text NOT NULL, changes longtext NOT NULL, inverse longtext, undone tinyint NOT NULL DEFAULT 0',
    ];
    private const SETTINGS = ['WISP_CONNECTION', 'WISP_PENDING', 'WISP_LEAVING', 'WISP_ACTIONS'];

    public static function table(string $name): string
    {
        return _DB_PREFIX_ . $name;
    }

    public static function install(): bool
    {
        foreach (self::TABLES as $name => $columns) {
            if (!Db::getInstance()->execute('CREATE TABLE IF NOT EXISTS ' . self::table($name) . " ($columns) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4")) {
                return false;
            }
        }
        return true;
    }

    public static function remove(): void
    {
        foreach (array_keys(self::TABLES) as $name) {
            Db::getInstance()->execute('DROP TABLE IF EXISTS ' . self::table($name));
        }
        foreach (self::SETTINGS as $name) {
            Configuration::deleteByName($name);
        }
    }

    public static function setting(string $name): ?array
    {
        $kept = json_decode((string) Configuration::getGlobalValue($name), true);
        if (!is_array($kept)) {
            return null;
        }
        return $kept;
    }

    /** Null forgets it. */
    public static function keep(string $name, ?array $value): void
    {
        if ($value === null) {
            Configuration::deleteByName($name);
            return;
        }
        Configuration::updateGlobalValue($name, (string) json_encode($value), true);
    }

    /** Stops when the database refused: the change around it must not go on. */
    private static function must(bool $done): void
    {
        if (!$done) {
            throw new \RuntimeException('The database refused a change: ' . Db::getInstance()->getMsgError());
        }
    }

    private static function quoted(mixed $value): string
    {
        if ($value === null) {
            return 'NULL';
        }
        return "'" . Db::getInstance()->escape((string) $value, true) . "'";
    }

    public static function insert(string $table, array $row): void
    {
        self::must(Db::getInstance()->execute('INSERT INTO ' . self::table($table) . ' (' . implode(', ', array_keys($row)) . ') VALUES (' . implode(', ', array_map([self::class, 'quoted'], $row)) . ')'));
    }

    /** @return int How many rows changed. */
    public static function update(string $table, array $row, array $where): int
    {
        $pairs = fn (array $values, string $between) => implode($between, array_map(fn (string $name, mixed $value) => "$name = " . self::quoted($value), array_keys($values), $values));
        self::must(Db::getInstance()->execute('UPDATE ' . self::table($table) . ' SET ' . $pairs($row, ', ') . ' WHERE ' . $pairs($where, ' AND ')));
        return Db::getInstance()->Affected_Rows();
    }

    public static function row(string $table, string $key, string $value): ?array
    {
        $rows = self::rows('SELECT * FROM ' . self::table($table) . " WHERE $key = " . self::quoted($value));
        return $rows[0] ?? null;
    }

    public static function rows(string $query): array
    {
        $rows = Db::getInstance()->executeS($query, true, false);
        self::must(is_array($rows));
        return $rows;
    }

    public static function now(): string
    {
        return gmdate('Y-m-d H:i:s');
    }

    public static function newID(): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0F) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3F) | 0x80);
        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($bytes), 4));
    }
}
