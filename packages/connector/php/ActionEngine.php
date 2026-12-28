<?php

namespace Wisp\Embed;

/*
 * Makes tools and cards out of the actions that a platform declares, and
 * that nobody at Wisp wrote. An action declared as read only runs at once,
 * with the rights of the person. Every other one becomes a card. isOn says
 * which ones the owner lets the Assistant use.
 */
final class ActionEngine
{
    private const MOST_LISTED = 60;
    private const MOST_DETAILED = 6;
    private const MOST_CHARACTERS = 20_000;
    private const VERBS = ['get', 'read', 'query', 'list', 'search', 'update', 'create', 'add', 'set', 'edit', 'delete', 'trash', 'cancel', 'approve', 'reject', 'manage', 'status', 'state', 'reschedule', 'upsert', 'move', 'toggle', 'save', 'reply', 'change', 'replace', 'discard', 'text', 'words', 'by', 'id', 'details', 'info'];

    /**
     * @param array<string, Action> $actions
     * @param \Closure(Action): bool $isOn
     */
    public function __construct(private readonly array $actions, private readonly \Closure $isOn)
    {
    }

    /** Every action by the extension that declared it, for the page where the owner chooses. */
    public function choices(): array
    {
        $groups = [];
        foreach ($this->actions as $action) {
            $groups[$action->source][] = ['name' => $action->name, 'label' => $action->label, 'about' => $action->about, 'isRead' => $action->isRead, 'isOn' => ($this->isOn)($action), 'isRisky' => ActionCard::isRisky($action->name)];
        }
        ksort($groups);
        return $groups;
    }

    /** What differs from the usual choice, so that an action added later starts as usual. @param string[] $on @return array<string, bool> */
    public function chosen(array $on): array
    {
        $chosen = [];
        foreach ($this->actions as $action) {
            $isOn = in_array($action->name, $on, true);
            if ($isOn !== $action->isUsual()) {
                $chosen[$action->name] = $isOn;
            }
        }
        return $chosen;
    }

    private function find(mixed $name): Action
    {
        $action = $this->actions[(string) $name] ?? null;
        if (!$action) {
            throw new Refusal('There is no such action. Search for it with readActions.');
        }
        if (!($this->isOn)($action)) {
            throw new Refusal('This action is turned off here. The owner turns it on, on the Wisp page.');
        }
        return $action;
    }

    private static function level(Action $action): string
    {
        if ($action->isRead) {
            return 'read';
        }
        return 'needsApproval';
    }

    /** The actions that fit some words, with how to call them when there are few. */
    private function search(string $words): array
    {
        $wanted = array_filter((array) preg_split('/[^\p{L}\p{N}]+/u', mb_strtolower($words)), fn (string $word) => mb_strlen($word) > 2);
        $found = [];
        foreach (array_filter($this->actions, $this->isOn) as $name => $action) {
            $text = mb_strtolower("$name {$action->label} {$action->about}");
            $points = count(array_filter($wanted, fn (string $word) => str_contains($text, rtrim($word, 's'))));
            if (!$wanted || $points > 0) {
                $found[] = ['action' => $action, 'points' => $points + count(array_filter($wanted, fn (string $word) => str_contains($name, rtrim($word, 's'))))];
            }
        }
        usort($found, fn (array $left, array $right) => $right['points'] <=> $left['points']);
        $best = $found[0]['points'] ?? 0;
        $detailed = array_slice(array_filter($found, fn (array $entry) => $wanted && $entry['points'] >= max(1, $best - 1)), 0, self::MOST_DETAILED);
        $list = [];
        foreach (array_slice($found, 0, self::MOST_LISTED) as $index => $entry) {
            $action = $entry['action'];
            $line = ['action' => $action->name, 'level' => self::level($action), 'does' => mb_substr($action->about, 0, 160)];
            if ($index < count($detailed)) {
                $line = [...$line, 'does' => $action->about, 'input' => $action->schema];
            }
            $list[] = $line;
        }
        return ['note' => 'Only the first ones say their input: search with other words to see how to call another one.', 'found' => count($found), 'actions' => $list];
    }

    private static function plain(mixed $result): array
    {
        return (array) json_decode((string) json_encode($result), true);
    }

    /** A read that helps a card. What it refuses is only not known. */
    private static function tried(Action $reader, array $input): array
    {
        try {
            if (!($reader->may)($input)) {
                return [];
            }
            return self::plain(($reader->run)($input));
        } catch (Refusal) {
            return [];
        }
    }

    /** An answer that the model can hold. A longer one is cut, and says so. */
    private static function bounded(mixed $answer): array
    {
        $text = (string) json_encode($answer, JSON_UNESCAPED_UNICODE);
        if (strlen($text) <= self::MOST_CHARACTERS) {
            return ['answer' => $answer];
        }
        return ['note' => 'This is only the beginning. Ask again for less, with a search, a page or a limit.', 'beginning' => mb_strcut($text, 0, self::MOST_CHARACTERS)];
    }

    public function read(string $tool, array $arguments): array
    {
        if ($tool === 'readActions') {
            return $this->search((string) ($arguments['search'] ?? ''));
        }
        $action = $this->find($arguments['action'] ?? '');
        $input = self::inputOf($arguments);
        if (!$action->isRead) {
            throw new Refusal('This action changes something: prepare it with proposeAction.');
        }
        if (!($action->may)($input)) {
            throw new Refusal('notAllowed');
        }
        return self::bounded(Contacts::hide(($action->run)($input), $action->name));
    }

    /** @return string[] What an action is about: amelia/update-appointment-status is about an appointment. */
    private static function noun(Action $action): array
    {
        if ($action->thing !== '') {
            return [$action->thing];
        }
        $words = (array) preg_split('/[-_]/', substr($action->name, (int) strpos($action->name, '/') + 1));
        return array_values(array_map(fn (string $word) => rtrim($word, 's'), array_diff($words, self::VERBS)));
    }

    /*
     * What the thing looks like now, read by the action of the same extension
     * that reads one of them by its ID. Empty when there is none: the card
     * then shows no value before, and nothing offers to take the change back.
     */
    private function now(Action $action, array $input): array
    {
        $noun = self::noun($action);
        $one = $this->single($action, $input, $noun);
        if ($one) {
            return $one;
        }
        return $this->listed($action, $input);
    }

    /** What a new thing belongs to, such as the product of a sale. It names the thing on the card, and is no value before. */
    private function holder(Action $action, array $input): array
    {
        $noun = self::noun($action);
        while (count($noun) > 1) {
            array_pop($noun);
            $found = $this->single($action, $input, $noun);
            if ($found) {
                return $found;
            }
        }
        return [];
    }

    /** @param string[] $noun */
    private function single(Action $action, array $input, array $noun): array
    {
        $space = $action->space();
        $keys = array_combine(array_map([ActionCard::class, 'key'], array_keys($input)), array_values($input));
        foreach ($this->actions as $name => $reader) {
            if (!$reader->isRead || $reader->space() !== $space || self::noun($reader) !== $noun || preg_match('/(^|[\/_-])(list|query|search)([_-]|$)/', $name)) {
                continue;
            }
            $schema = $reader->schema;
            $asked = array_filter(array_keys((array) ($schema['properties'] ?? [])), [ActionCard::class, 'isID']);
            $given = [];
            foreach ($asked as $key) {
                $value = $keys[ActionCard::key($key)] ?? $keys[ActionCard::key(implode('', $noun) . 'id')] ?? $keys['id'] ?? null;
                if (is_scalar($value)) {
                    $given[$key] = $value;
                }
            }
            if (!$given || array_diff((array) ($schema['required'] ?? []), array_keys($given))) {
                continue;
            }
            $read = self::tried($reader, $given);
            if ($read) {
                $one = self::withID($read, current($given));
                if ($one) {
                    return $one;
                }
                return self::unwrapped($read);
            }
        }
        return [];
    }

    /** The thing among those that the extension lists, for one that has no action to read a single one. */
    private function listed(Action $action, array $input): array
    {
        $space = $action->space();
        $noun = self::noun($action);
        $wanted = $input['id'] ?? null;
        foreach ($input as $name => $value) {
            if (ActionCard::key((string) $name) === ActionCard::key(implode('', $noun) . 'id')) {
                $wanted = $value;
            }
        }
        foreach ($this->actions as $name => $reader) {
            if (!is_scalar($wanted) || !$reader->isRead || $reader->space() !== $space || self::noun($reader) !== $noun || ($reader->schema['required'] ?? [])) {
                continue;
            }
            $found = self::fromList($reader, $wanted);
            if ($found) {
                return $found;
            }
        }
        return [];
    }

    /** The thing with this ID. The outer ones are looked at first, since what a thing holds counts its own IDs. */
    private static function withID(array $data, string|int|float|bool $wanted): array
    {
        $level = [$data];
        while ($level) {
            foreach ($level as $part) {
                if (!array_is_list($part) && (string) ($part['id'] ?? $part['ID'] ?? '') === (string) $wanted) {
                    return $part;
                }
            }
            $level = array_merge(...array_map(fn (array $part) => array_values(array_filter($part, 'is_array')), $level));
        }
        return [];
    }

    private static function fromList(Action $reader, string|int|float|bool $wanted): array
    {
        return self::withID(self::tried($reader, self::narrowed($reader, $wanted)), $wanted);
    }

    /** How to ask a list for one thing in any state, when its input allows it. */
    private static function narrowed(Action $reader, string|int|float|bool $wanted): array
    {
        $input = [];
        foreach ((array) ($reader->schema['properties'] ?? []) as $name => $property) {
            if ($name === 'include' && is_numeric($wanted)) {
                $input[$name] = [(int) $wanted];
            }
            $any = array_values(array_intersect(['all', 'any'], (array) ($property['enum'] ?? [])));
            if ($any && in_array($name, ['status', 'state'], true)) {
                $input[$name] = $any[0];
            }
        }
        return $input;
    }

    /** {"customer": {…}} and {"items": [{…}]} are the thing itself. */
    private static function unwrapped(array $result): array
    {
        $parts = array_filter($result, 'is_array');
        if (count($parts) === 1 && count($result) <= 3) {
            $part = current($parts);
            if (array_is_list($part) && count($part) === 1 && is_array($part[0])) {
                return $part[0];
            }
            if (!array_is_list($part)) {
                return $part;
            }
        }
        return $result;
    }

    private static function inputOf(array $arguments): array
    {
        $input = $arguments['input'] ?? [];
        if (!is_array($input)) {
            throw new Refusal('input is an object, as readActions gives it.');
        }
        return $input;
    }

    public function mustHave(array $subject): void
    {
        $action = $this->find($subject['action'] ?? '');
        if (!($action->may)(self::inputOf($subject))) {
            throw new Refusal('notAllowed');
        }
    }

    public function prepare(array $arguments): array
    {
        $action = $this->find($arguments['action'] ?? '');
        if ($action->isRead) {
            throw new Refusal('This action only reads: call it with useAction.');
        }
        $input = self::inputOf($arguments);
        Contacts::mustBeKnown($input);
        $now = $this->now($action, $input);
        $fields = ActionCard::fields($action->schema, $input, $now);
        $note = '';
        if ($action->undo === null && self::former($action, $input, $now) === null) {
            $note = 'Wisp cannot take this back afterwards.';
        }
        $shown = $now;
        if (!$shown) {
            $shown = $this->holder($action, $input);
        }
        $about = ActionCard::about(array_diff_key($shown, array_fill_keys(array_column($fields, 'name'), true)));
        return ['title' => $action->label, 'note' => $note, 'about' => [...$about, ...$this->things($action, $input, $shown), ['label' => 'With', 'value' => $action->source]], 'fields' => $fields, 'outcomes' => [['key' => 'approve', 'label' => $action->label]]];
    }

    /** The names behind the IDs of an input, such as the customer and the service of a new appointment. */
    private function things(Action $action, array $input, array $now): array
    {
        $lines = [];
        $known = (array) ($action->schema['properties'] ?? []);
        foreach ($input as $name => $value) {
            $isItself = $now && in_array((string) $value, [(string) ($now['id'] ?? ''), (string) ($now['ID'] ?? '')], true);
            if (!ActionCard::isID((string) $name) || !is_scalar($value) || $isItself) {
                continue;
            }
            $found = ActionCard::nameOf($this->named($action, (string) $name, (array) ($known[$name] ?? []), $value));
            if ($found === '') {
                $found = "No. $value";
            }
            $lines[] = ['label' => ActionCard::thing((string) $name), 'value' => $found];
        }
        return $lines;
    }

    /** What an ID stands for, read with the action that its description names, else with one about the same kind of thing. */
    private function named(Action $action, string $name, array $schema, string|int|float|bool $wanted): array
    {
        $space = $action->space();
        preg_match_all('/[a-z0-9-]+\/[a-z0-9-]+/', (string) ($schema['description'] ?? ''), $cited);
        $noun = [rtrim(ActionCard::key(ActionCard::thing($name)), 's')];
        foreach ($this->actions as $readerName => $reader) {
            $isAbout = $reader->space() === $space && self::noun($reader) === $noun;
            if (!$reader->isRead || (!$isAbout && !in_array($readerName, $cited[0], true)) || ($reader->schema['required'] ?? [])) {
                continue;
            }
            $found = self::fromList($reader, $wanted);
            if ($found) {
                return $found;
            }
        }
        return $this->within($space, $noun[0], $wanted);
    }

    /** A thing that the extension only shows inside another one, such as the booking inside an appointment. */
    private function within(string $space, string $noun, string|int|float|bool $wanted): array
    {
        foreach ($this->actions as $name => $reader) {
            if (!$reader->isRead || $reader->space() !== $space || !preg_match("/\/(list|get)[_-]/", $name) || ($reader->schema['required'] ?? [])) {
                continue;
            }
            $found = self::withID(self::held(self::tried($reader, []), $noun), $wanted);
            if ($found) {
                return $found;
            }
        }
        return [];
    }

    /** Every list of some kind of thing, wherever it is in an answer. */
    private static function held(array $data, string $noun): array
    {
        $lists = [];
        foreach (array_filter($data, 'is_array') as $name => $part) {
            if (is_string($name) && rtrim(ActionCard::key($name), 's') === $noun) {
                $lists[] = $part;
                continue;
            }
            $lists = [...$lists, ...self::held($part, $noun)];
        }
        return $lists;
    }

    /** The values to send again to put the thing back, when each one that changes is known. */
    private static function former(Action $action, array $input, array $now): ?array
    {
        if ($action->isFinal) {
            return null;
        }
        $schema = (array) ($action->schema['properties'] ?? []);
        $known = array_combine(array_map([ActionCard::class, 'key'], array_keys($now)), array_values($now));
        $former = $input;
        foreach ($input as $name => $value) {
            if (ActionCard::isID((string) $name)) {
                continue;
            }
            $before = $known[ActionCard::key((string) $name)] ?? null;
            if (!is_scalar($before)) {
                return null;
            }
            $former[$name] = self::shaped($before, $value, (string) ($schema[$name]['pattern'] ?? ''));
            if (is_bool($value)) {
                $former[$name] = (bool) $before;
            }
        }
        return $former;
    }

    /** 2027-01-04 16:00:00 is read where 2027-01-04 16:00 is written. */
    private static function shaped(string|int|float|bool $before, mixed $value, string $pattern): string|int|float|bool
    {
        if ($pattern === '' || !is_string($before) || preg_match("~$pattern~u", $before) === 1) {
            return $before;
        }
        return mb_substr($before, 0, mb_strlen((string) $value));
    }

    public function fingerprint(array $subject): string
    {
        $action = $this->actions[(string) ($subject['action'] ?? '')] ?? null;
        $now = [];
        if ($action) {
            $now = $this->now($action, self::inputOf($subject));
        }
        return hash('sha256', (string) json_encode([$subject['action'] ?? '', $now]));
    }

    /** Runs an approved card. Gives a sentence for the log, and what undoing needs, or null when nothing can take it back. @return array{string, ?array} */
    public function write(array $arguments, array $values): array
    {
        $action = $this->find($arguments['action'] ?? '');
        $input = ActionCard::input($action->schema, self::inputOf($arguments), $values);
        $now = $this->now($action, $input);
        $result = self::plain(($action->run)($input));
        $subject = ['action' => $action->name, 'input' => $input];
        if ($action->undo) {
            [$name, $back] = ($action->undo)($input, $result);
            return [$action->label, ['subject' => $subject, 'action' => $name, 'input' => $back]];
        }
        $former = self::former($action, $input, $now);
        if ($former === null || $this->now($action, $input) === $now) {
            return [$action->label, null];
        }
        return [$action->label, ['subject' => $subject, 'action' => $action->name, 'input' => $former]];
    }

    public function undo(array $inverse): void
    {
        $action = $this->actions[$inverse['action']] ?? throw new Refusal('changedSince');
        if (!($action->may)($inverse['input'])) {
            throw new Refusal('notAllowed');
        }
        ($action->run)($inverse['input']);
    }
}
