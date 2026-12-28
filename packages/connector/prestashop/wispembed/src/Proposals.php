<?php

namespace Wisp\Embed;

use Context;

/*
 * The changes that wait for a person. Approving one takes the card first,
 * in one step of the database, so that two people pressing at once write
 * once. A card whose subject changed meanwhile is out of date.
 */
final class Proposals
{
    private const LIFETIME_SECONDS = 86400;
    private const TAKE_BACK = 'undoChange';
    private const WAITS = 30;
    private const WAIT_MICROSECONDS = 150_000;

    private static function shown(array $row): array
    {
        $proposal = ['proposalID' => $row['proposalID'], 'tool' => $row['tool'], 'state' => $row['state'], 'about' => [], 'outcomes' => [], 'others' => [], ...json_decode($row['card'], true)];
        if ($row['state'] === 'applying') {
            $proposal = [...$proposal, 'state' => 'failed', 'problem' => 'This change was started and its end is not known. Look at the shop before you do it again.'];
        }
        $proposal['undoable'] = (bool) ($row['entryID'] ?? '') && !($proposal['isFinal'] ?? true);
        foreach (['summary', 'entryID'] as $name) {
            if ($row[$name] ?? '') {
                $proposal[$name] = $row[$name];
            }
        }
        return $proposal;
    }

    public static function propose(string $tool, array $arguments): array
    {
        $card = self::prepared($tool, $arguments);
        self::replace($tool, $arguments);
        $row = ['proposalID' => Store::newID(), 'tool' => $tool, 'arguments' => (string) json_encode($arguments), 'card' => (string) json_encode($card), 'fingerprint' => self::fingerprint($tool, $arguments), 'state' => 'waiting', 'createdAt' => Store::now()];
        Store::insert('wisp_proposals', $row);
        return self::shown($row);
    }

    private static function prepared(string $tool, array $arguments): array
    {
        if ($tool === self::TAKE_BACK) {
            $entry = self::entryOf((string) ($arguments['entryID'] ?? ''));
            $about = array_map(fn (array $change) => ['label' => $change['label'], 'value' => "{$change['after']} → {$change['before']}"], json_decode($entry['changes'], true));
            return ['title' => "Take back: {$entry['title']}", 'note' => '', 'about' => $about, 'fields' => [], 'outcomes' => [['key' => 'undo', 'label' => 'Take it back']]];
        }
        if ($tool !== 'proposeAction') {
            throw new Refusal("No tool named $tool");
        }
        Actions::engine()->mustHave($arguments);
        return Actions::engine()->prepare($arguments);
    }

    private static function fingerprint(string $tool, array $arguments): string
    {
        if ($tool === self::TAKE_BACK) {
            return hash('sha256', (string) $arguments['entryID']);
        }
        return Actions::engine()->fingerprint($arguments);
    }

    private static function subject(array $arguments): string
    {
        $which = array_filter((array) ($arguments['input'] ?? []), fn (string|int $name) => ActionCard::isID((string) $name), ARRAY_FILTER_USE_KEY);
        return ($arguments['action'] ?? $arguments['entryID'] ?? '') . json_encode($which);
    }

    /** The newest card for one thing takes the place of the ones that still wait. */
    private static function replace(string $tool, array $arguments): void
    {
        foreach (Store::rows('SELECT proposalID, tool, arguments FROM ' . Store::table('wisp_proposals') . " WHERE state = 'waiting'") as $former) {
            if ($former['tool'] === $tool && self::subject(json_decode($former['arguments'], true)) === self::subject($arguments)) {
                Store::update('wisp_proposals', ['state' => 'replaced'], ['proposalID' => $former['proposalID'], 'state' => 'waiting']);
            }
        }
    }

    private static function read(string $proposalID): array
    {
        $row = Store::row('wisp_proposals', 'proposalID', $proposalID) ?? throw new Refusal('proposalNotFound');
        if ($row['tool'] !== self::TAKE_BACK) {
            Actions::engine()->mustHave(json_decode($row['arguments'], true));
        }
        return $row;
    }

    private static function isOutdated(array $row): bool
    {
        return $row['state'] === 'waiting' && (strtotime($row['createdAt'] . ' UTC') < time() - self::LIFETIME_SECONDS || !hash_equals($row['fingerprint'], self::fingerprint($row['tool'], json_decode($row['arguments'], true))));
    }

    public static function show(string $proposalID): array
    {
        $row = self::read($proposalID);
        return [...self::shown($row), 'outdated' => self::isOutdated($row)];
    }

    public static function again(string $proposalID): array
    {
        $row = self::read($proposalID);
        return self::propose($row['tool'], json_decode($row['arguments'], true));
    }

    public static function refuse(string $proposalID): array
    {
        self::read($proposalID);
        Store::update('wisp_proposals', ['state' => 'refused'], ['proposalID' => $proposalID, 'state' => 'waiting']);
        return self::show($proposalID);
    }

    public static function apply(string $proposalID, array $values): array
    {
        $row = self::read($proposalID);
        if ($row['state'] !== 'waiting') {
            return self::shown($row);
        }
        if (self::isOutdated($row)) {
            Store::update('wisp_proposals', ['state' => 'stale'], ['proposalID' => $proposalID, 'state' => 'waiting']);
            return self::shown(self::read($proposalID));
        }
        $card = json_decode($row['card'], true);
        $checked = [];
        foreach ($card['fields'] as $field) {
            $checked[$field['name']] = Fields::checked($field, $values);
        }
        if (Store::update('wisp_proposals', ['state' => 'applying'], ['proposalID' => $proposalID, 'state' => 'waiting']) !== 1) {
            return self::shown(self::settled($proposalID));
        }
        try {
            $done = self::written($row, $card, $checked);
        } catch (\Throwable $error) {
            Store::update('wisp_proposals', ['state' => 'waiting'], ['proposalID' => $proposalID, 'state' => 'applying']);
            throw $error;
        }
        Store::update('wisp_proposals', $done, ['proposalID' => $proposalID]);
        return self::shown(self::read($proposalID));
    }

    /** Somebody else is approving this card: their outcome is the answer. */
    private static function settled(string $proposalID): array
    {
        for ($wait = 0; $wait < self::WAITS; $wait += 1) {
            $row = self::read($proposalID);
            if ($row['state'] !== 'applying') {
                return $row;
            }
            usleep(self::WAIT_MICROSECONDS);
        }
        return self::read($proposalID);
    }

    private static function written(array $row, array $card, array $checked): array
    {
        $arguments = json_decode($row['arguments'], true);
        if ($row['tool'] === self::TAKE_BACK) {
            $entry = self::undo($arguments['entryID']);
            return ['state' => 'applied', 'summary' => "Undone: {$entry['title']}"];
        }
        [$summary, $inverse] = Actions::engine()->write($arguments, $checked);
        if ($inverse) {
            $inverse['after'] = Actions::engine()->fingerprint($inverse['subject']);
        }
        $changes = Fields::changes($card['fields'], $checked);
        foreach ($card['fields'] as $index => $field) {
            $card['fields'][$index]['value'] = $checked[$field['name']];
        }
        $card['isFinal'] = $inverse === null;
        return ['state' => 'applied', 'summary' => $summary, 'entryID' => self::log($summary, $changes, $inverse), 'card' => (string) json_encode($card)];
    }

    private static function log(string $title, array $changes, ?array $inverse): string
    {
        $entryID = Store::newID();
        $employee = Context::getContext()->employee;
        $kept = null;
        if ($inverse) {
            $kept = (string) json_encode($inverse);
        }
        Store::insert('wisp_log', ['entryID' => $entryID, 'createdAt' => Store::now(), 'staffName' => trim("$employee->firstname $employee->lastname"), 'title' => $title, 'changes' => (string) json_encode($changes), 'inverse' => $kept, 'undone' => 0]);
        return $entryID;
    }

    private static function entry(array $row): array
    {
        return ['entryID' => $row['entryID'], 'at' => gmdate('c', (int) strtotime($row['createdAt'] . ' UTC')), 'staffName' => $row['staffName'], 'title' => $row['title'], 'changes' => json_decode($row['changes'], true), 'undoable' => $row['inverse'] !== null, 'undone' => (bool) $row['undone']];
    }

    public static function entries(int $limit = 50): array
    {
        return array_map([self::class, 'entry'], Store::rows('SELECT * FROM ' . Store::table('wisp_log') . " ORDER BY position DESC LIMIT $limit"));
    }

    /** The latest changes for the Assistant, with what can still be taken back. */
    public static function activity(): array
    {
        return ['activity' => array_map(fn (array $entry) => ['entryID' => $entry['entryID'], 'what' => $entry['title'], 'who' => $entry['staffName'], 'at' => $entry['at'], 'canBeTakenBack' => $entry['undoable'] && !$entry['undone']], self::entries(30))];
    }

    private static function entryOf(string $entryID): array
    {
        $row = Store::row('wisp_log', 'entryID', $entryID) ?? throw new Refusal('entryNotFound');
        if ($row['undone'] || $row['inverse'] === null) {
            throw new Refusal('This cannot be taken back. Read the activity for what can.');
        }
        return $row;
    }

    public static function undo(string $entryID): array
    {
        $row = self::entryOf($entryID);
        $inverse = json_decode($row['inverse'], true);
        Actions::engine()->mustHave($inverse['subject']);
        if (!hash_equals($inverse['after'], Actions::engine()->fingerprint($inverse['subject']))) {
            throw new Refusal('changedSince');
        }
        if (Store::update('wisp_log', ['undone' => 1], ['entryID' => $entryID, 'undone' => 0]) !== 1) {
            return self::entry([...$row, 'undone' => 1]);
        }
        try {
            Actions::engine()->undo($inverse);
        } catch (\Throwable $error) {
            Store::update('wisp_log', ['undone' => 0], ['entryID' => $entryID]);
            throw $error;
        }
        $back = array_map(fn (array $change) => ['label' => $change['label'], 'before' => $change['after'], 'after' => $change['before']], json_decode($row['changes'], true));
        self::log("Undone: {$row['title']}", $back, null);
        return self::entry([...$row, 'undone' => 1]);
    }
}
