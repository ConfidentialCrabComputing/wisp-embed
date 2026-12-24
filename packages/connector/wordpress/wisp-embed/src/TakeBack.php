<?php

namespace Wisp\Embed;

/** The card that takes back one line of the activity log. Proposals runs the undo of that line when a person approves it. */
final class TakeBack implements Change
{
    private static function entry(array $subject): array
    {
        $entry = Store::row('wispLog', 'entryID', (string) ($subject['entryID'] ?? ''));
        if (!$entry || $entry['undone'] || !$entry['inverse']) {
            throw new Refusal('This cannot be taken back. Read the activity for what can.');
        }
        return $entry;
    }

    public static function mustHave(string $tool, array $subject): void
    {
        if (!Routes::maySee()) {
            throw new Refusal('notAllowed');
        }
    }

    public static function prepare(string $tool, array $arguments): array
    {
        $entry = self::entry($arguments);
        $about = array_map(fn (array $change) => ['label' => $change['label'], 'value' => "{$change['after']} → {$change['before']}"], json_decode($entry['changes'], true));
        return ['title' => "Take back: {$entry['title']}", 'note' => '', 'about' => $about, 'fields' => [], 'outcomes' => [['key' => 'undo', 'label' => 'Take it back']]];
    }

    public static function lock(array $subject): void
    {
    }

    public static function fingerprint(string $tool, array $subject): string
    {
        return hash('sha256', self::entry($subject)['entryID']);
    }

    public static function write(string $tool, array $arguments, array $values): array
    {
        throw new Refusal('This cannot be taken back.');
    }

    public static function finish(string $tool, array $arguments, array $values, array $applied): string
    {
        return $applied['summary'];
    }

    public static function undo(string $tool, array $inverse, string $since): void
    {
    }
}
