<?php

namespace Wisp\Embed;

/*
 * Changes that wait for a person. A proposal keeps what it was made from as
 * a fingerprint. Approving it locks the proposal and its subject, compares
 * the fingerprint, writes, and logs, all in one transaction: a second
 * approval reads the first outcome, and something that changed in between is
 * left alone.
 */
final class Proposals
{
    private const LIFETIME_SECONDS = 86400;
    private const TAKE_BACK = 'undoChange';
    private const ACTION = 'proposeAction';
    /** Every other change is about one product. */
    private const FAMILIES = [
        'proposeSales' => Sales::class,
        'proposeNewProduct' => NewProducts::class,
        'shipOrder' => Orders::class,
        'holdOrder' => Orders::class,
        'draftOrderNote' => Orders::class,
        'proposeCoupon' => Coupons::class,
        'endCoupon' => Coupons::class,
        self::ACTION => Actions::class,
        self::TAKE_BACK => TakeBack::class,
    ];
    /** These write to someone, so no card offers to take them back. */
    private const FINAL = [self::TAKE_BACK, 'draftRestockMessage', 'shipOrder', 'draftOrderNote'];

    /** @return class-string<Change> */
    private static function family(string $tool): string
    {
        return self::FAMILIES[$tool] ?? ProductChanges::class;
    }

    private static function shown(array $row): array
    {
        $proposal = ['proposalID' => $row['proposalID'], 'tool' => $row['tool'], 'state' => $row['state'], 'about' => [], 'outcomes' => [], 'others' => [], ...json_decode($row['card'], true)];
        $proposal['undoable'] = (bool) $row['entryID'] && !in_array($row['tool'], self::FINAL, true) && !($proposal['isFinal'] ?? false);
        foreach (['summary', 'entryID'] as $name) {
            if ($row[$name]) {
                $proposal[$name] = $row[$name];
            }
        }
        return $proposal;
    }

    public static function propose(string $tool, array $arguments): array
    {
        global $wpdb;
        $family = self::family($tool);
        $family::mustHave($tool, $arguments);
        $card = $family::prepare($tool, $arguments);
        self::replace($tool, self::subject($arguments));
        $row = ['proposalID' => wp_generate_uuid4(), 'tool' => $tool, 'arguments' => wp_json_encode($arguments), 'card' => wp_json_encode($card), 'fingerprint' => $family::fingerprint($tool, $arguments), 'state' => 'waiting', 'createdAt' => Store::now()];
        Store::must($wpdb->insert(Store::table('wispProposals'), $row));
        return self::shown([...$row, 'summary' => null, 'entryID' => null]);
    }

    /** What a change is about: the IDs in its arguments. Two cards with one subject would undo each other. */
    private static function subject(array $arguments): string
    {
        if (isset($arguments['action'])) {
            $which = array_filter((array) ($arguments['input'] ?? []), fn (string|int $name) => ActionCard::isID((string) $name), ARRAY_FILTER_USE_KEY);
            return $arguments['action'] . wp_json_encode($which);
        }
        $about = array_filter($arguments, fn (mixed $value, string $name) => str_ends_with($name, 'ID') && is_scalar($value) && (string) $value !== '', ARRAY_FILTER_USE_BOTH);
        ksort($about);
        return implode('&', array_map(fn (string $name, mixed $value) => "$name=$value", array_keys($about), $about));
    }

    /** The newest card for one thing takes the place of the ones that still wait. */
    private static function replace(string $tool, string $subject): void
    {
        global $wpdb;
        if ($subject === '') {
            return;
        }
        $waiting = $wpdb->get_results($wpdb->prepare('SELECT proposalID, arguments FROM ' . Store::table('wispProposals') . ' WHERE tool = %s AND state = %s', $tool, 'waiting'), ARRAY_A);
        foreach ($waiting as $former) {
            if (self::subject(json_decode($former['arguments'], true)) === $subject) {
                Store::must($wpdb->update(Store::table('wispProposals'), ['state' => 'replaced'], ['proposalID' => $former['proposalID'], 'state' => 'waiting']));
            }
        }
    }

    /** Whether the card would come out differently now, so that it can be prepared again before a person presses it. */
    private static function isOutdated(array $row): bool
    {
        if ($row['state'] !== 'waiting' || $row['tool'] === self::TAKE_BACK) {
            return false;
        }
        try {
            return !hash_equals($row['fingerprint'], self::family($row['tool'])::fingerprint($row['tool'], json_decode($row['arguments'], true)));
        } catch (Refusal) {
            return true;
        }
    }

    /** Prepares a change that went out of date again, from the shop as it is now. */
    public static function again(string $proposalID): array
    {
        $row = self::allowed($proposalID);
        return self::propose($row['tool'], json_decode($row['arguments'], true));
    }

    public static function read(string $proposalID, bool $lock = false): array
    {
        return Store::row('wispProposals', 'proposalID', $proposalID, $lock) ?? throw new Refusal('proposalNotFound');
    }

    public static function show(string $proposalID): array
    {
        $row = self::allowed($proposalID);
        return [...self::shown($row), 'outdated' => self::isOutdated($row)];
    }

    private static function allowed(string $proposalID): array
    {
        $row = self::read($proposalID);
        self::family($row['tool'])::mustHave($row['tool'], json_decode($row['arguments'], true));
        return $row;
    }

    /** Applies one card. An e-mail leaves only after everything is stored, since it cannot be taken back with the rest. */
    public static function apply(string $proposalID, array $values): array
    {
        global $wpdb;
        $asked = self::allowed($proposalID);
        if ($asked['tool'] === self::TAKE_BACK && $asked['state'] === 'waiting') {
            $entry = self::undo((string) json_decode($asked['arguments'], true)['entryID']);
            Store::must($wpdb->update(Store::table('wispProposals'), ['state' => 'applied', 'summary' => "Undone: {$entry['title']}"], ['proposalID' => $proposalID]));
            return self::shown(self::read($proposalID));
        }
        ['proposal' => $applied, 'approved' => $approved] = self::store($proposalID, $values);
        if ($approved === null) {
            return $applied;
        }
        $arguments = json_decode(self::read($proposalID)['arguments'], true);
        $summary = self::family($applied['tool'])::finish($applied['tool'], $arguments, $approved, $applied);
        if ($summary === $applied['summary']) {
            return $applied;
        }
        $wpdb->update(Store::table('wispLog'), ['inverse' => null, 'title' => $summary], ['entryID' => $applied['entryID']]);
        $wpdb->update(Store::table('wispProposals'), ['summary' => $summary], ['proposalID' => $proposalID]);
        return self::shown(self::read($proposalID));
    }

    /** Stores one approval. approved has the values that were written, only for the call that wrote them. */
    private static function store(string $proposalID, array $values): array
    {
        $arguments = json_decode(self::read($proposalID)['arguments'], true);
        return Store::together(function () use ($proposalID, $values, $arguments): array {
            global $wpdb;
            $row = self::read($proposalID, true);
            $tool = $row['tool'];
            $family = self::family($tool);
            $family::lock($arguments);
            $family::mustHave($tool, $arguments);
            if ($row['state'] !== 'waiting') {
                return ['proposal' => self::shown($row), 'approved' => null];
            }
            $card = json_decode($row['card'], true);
            $checked = [];
            foreach ($card['fields'] as $field) {
                $checked[$field['name']] = Fields::checked($field, $values);
            }
            $keys = array_column($card['outcomes'] ?? [], 'key');
            $checked['outcome'] = (string) ($values['outcome'] ?? $keys[0] ?? '');
            if (count($keys) > 1 && (!isset($values['outcome']) || !in_array($checked['outcome'], $keys, true))) {
                throw new Refusal('Choose one: ' . implode(', ', array_column($card['outcomes'], 'label')) . '.');
            }
            $late = strtotime($row['createdAt'] . ' UTC') < time() - self::LIFETIME_SECONDS;
            if ($late || !hash_equals($row['fingerprint'], $family::fingerprint($tool, $arguments))) {
                Store::must($wpdb->update(Store::table('wispProposals'), ['state' => 'stale'], ['proposalID' => $proposalID]));
                return ['proposal' => self::shown([...$row, 'state' => 'stale']), 'approved' => null];
            }
            if ($tool === 'proposeSale') {
                $checked = Sale::agreed(Shop::productOrVariation($arguments['productID']), $checked);
            }
            [$summary, $inverse] = $family::write($tool, $arguments, $checked);
            if ($inverse) {
                $family::lock($inverse['subject']);
                $inverse['after'] = $family::fingerprint($tool, $inverse['subject']);
            }
            $changes = Fields::changes($card['fields'], $checked);
            $card['isFinal'] = $inverse === null;
            foreach ($card['fields'] as $index => $field) {
                $card['fields'][$index]['value'] = $checked[$field['name']];
            }
            $entryID = self::log($tool, $summary, $changes, $inverse);
            $done = ['state' => 'applied', 'summary' => $summary, 'entryID' => $entryID, 'card' => wp_json_encode($card)];
            Store::must($wpdb->update(Store::table('wispProposals'), $done, ['proposalID' => $proposalID]));
            return ['proposal' => self::shown([...$row, ...$done]), 'approved' => $checked];
        });
    }

    public static function refuse(string $proposalID): array
    {
        global $wpdb;
        self::allowed($proposalID);
        Store::must($wpdb->update(Store::table('wispProposals'), ['state' => 'refused'], ['proposalID' => $proposalID, 'state' => 'waiting']));
        return self::show($proposalID);
    }

    public static function log(string $tool, string $title, array $changes, ?array $inverse): string
    {
        global $wpdb;
        $entryID = wp_generate_uuid4();
        $stored = null;
        if ($inverse) {
            $stored = wp_json_encode($inverse);
        }
        Store::must($wpdb->insert(Store::table('wispLog'), ['entryID' => $entryID, 'createdAt' => Store::now(), 'staffName' => wp_get_current_user()->display_name, 'tool' => $tool, 'title' => $title, 'changes' => wp_json_encode($changes), 'inverse' => $stored, 'undone' => 0]));
        return $entryID;
    }

    private static function entry(array $row): array
    {
        return ['entryID' => $row['entryID'], 'at' => gmdate('c', strtotime($row['createdAt'] . ' UTC')), 'staffName' => $row['staffName'], 'title' => $row['title'], 'changes' => json_decode($row['changes'], true), 'undoable' => $row['inverse'] !== null, 'undone' => (bool) $row['undone']];
    }

    /** The latest changes for the Assistant, with what can still be taken back. */
    public static function activity(): array
    {
        return ['activity' => array_map(fn (array $entry) => ['entryID' => $entry['entryID'], 'what' => $entry['title'], 'who' => $entry['staffName'], 'at' => $entry['at'], 'canBeTakenBack' => $entry['undoable'] && !$entry['undone']], self::entries(30))];
    }

    public static function entries(int $limit = 50): array
    {
        global $wpdb;
        return array_map([self::class, 'entry'], $wpdb->get_results($wpdb->prepare('SELECT * FROM ' . Store::table('wispLog') . ' ORDER BY position DESC LIMIT %d', $limit), ARRAY_A));
    }

    public static function undo(string $entryID): array
    {
        return Store::together(function () use ($entryID): array {
            global $wpdb;
            $row = Store::row('wispLog', 'entryID', $entryID, true) ?? throw new Refusal('entryNotFound');
            $inverse = json_decode($row['inverse'] ?? 'null', true);
            if ($row['undone'] || !$inverse) {
                return self::entry($row);
            }
            $family = self::family($row['tool']);
            $inverse['subject'] ??= ['productID' => $inverse['productID']];
            $family::lock($inverse['subject']);
            $family::mustHave($row['tool'], $inverse['subject']);
            if (!hash_equals($inverse['after'], $family::fingerprint($row['tool'], $inverse['subject']))) {
                throw new Refusal('changedSince');
            }
            $family::undo($row['tool'], $inverse, $row['createdAt']);
            Store::must($wpdb->update(Store::table('wispLog'), ['undone' => 1], ['entryID' => $entryID]));
            $back = array_map(fn (array $change) => ['label' => $change['label'], 'before' => $change['after'], 'after' => $change['before']], json_decode($row['changes'], true));
            self::log($row['tool'], "Undone: {$row['title']}", $back, null);
            return self::entry([...$row, 'undone' => 1]);
        });
    }
}
