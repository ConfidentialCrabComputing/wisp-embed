<?php

namespace Wisp\Embed;

/*
 * Draws the card of an action that nobody at Wisp wrote, from the JSON
 * schema of its input. The person sees each value that would be sent, with
 * the one it replaces when the business system could tell it, and edits the
 * simple ones. IDs, lists and nested values are shown and stay as they are.
 */
final class ActionCard
{
    private const LONG = 80;
    private const MOST_ABOUT = 6;
    private const FIRST = ['customername', 'clientname', 'contactname', 'fullname', 'name', 'firstname', 'lastname', 'author', 'title', 'servicename', 'eventname', 'productname', 'bookingstart', 'start', 'starttime', 'startdate', 'date', 'page', 'text', 'review', 'rating', 'email', 'phone', 'status', 'state', 'total', 'price', 'number'];

    /** Words of actions that destroy, or that touch money, access or settings. They start turned off. */
    private const RISKY = ['delete', 'trash', 'remove', 'erase', 'purge', 'refund', 'payment', 'gateway', 'payout', 'invoice', 'tax', 'setting', 'option', 'config', 'configure', 'role', 'permission', 'password', 'token', 'secret', 'key', 'import', 'export', 'backup', 'restore', 'plugin', 'theme', 'code', 'snippet', 'script', 'reset', 'bulk', 'batch', 'disconnect', 'connect', 'system', 'tool', 'license', 'webhook', 'robot', 'maintenance', 'execute', 'ability', 'cache', 'llm'];

    /** Only what the action does counts, and not the name of the extension before the slash. */
    public static function isRisky(string $name): bool
    {
        $words = array_map(fn (string $word) => rtrim($word, 's'), (array) preg_split('/[^a-z]+/', strtolower((string) preg_replace('/^.*\//', '', $name))));
        return array_intersect($words, self::RISKY) !== [];
    }

    /** update_status, updateStatus and "Update status" are one key. */
    public static function key(string $name): string
    {
        return strtolower((string) preg_replace('/[^a-z0-9]/i', '', $name));
    }

    public static function isID(string $name): bool
    {
        return preg_match('/(^ids?|_ids?|[a-z]I[Dd]s?)$/', $name) === 1;
    }

    private static function label(string $name, array $schema): string
    {
        $title = trim((string) ($schema['title'] ?? ''));
        if ($title !== '') {
            return $title;
        }
        $words = strtolower(trim((string) preg_replace(['/[_-]+/', '/([a-z])([A-Z])/'], [' ', '$1 $2'], $name)));
        return ucfirst($words);
    }

    private static function type(array $schema): string
    {
        $types = array_values(array_diff((array) ($schema['type'] ?? 'string'), ['null']));
        return (string) ($types[0] ?? 'string');
    }

    /** A value in words, for the parts of a card that are only shown. */
    public static function words(mixed $value): string
    {
        if (is_bool($value)) {
            return ['no', 'yes'][(int) $value];
        }
        if (!is_array($value)) {
            return Fields::plain((string) $value);
        }
        if (array_is_list($value) && array_filter($value, 'is_array') === []) {
            return implode(', ', array_map([self::class, 'words'], $value));
        }
        return implode("\n", array_map(fn (string|int $name, mixed $entry) => self::label((string) $name, []) . ': ' . str_replace("\n", '; ', self::words($entry)), array_keys($value), $value));
    }

    private static function field(string $name, array $schema, mixed $value, mixed $before, bool $isRequired): array
    {
        $label = self::label($name, $schema);
        $type = self::type($schema);
        if (is_array($before) || $before === '') {
            $before = null;
        }
        $more = [];
        if (!$isRequired) {
            $more['optional'] = true;
        }
        if (is_array($value)) {
            return Fields::make($name, $label, 'longText', null, mb_substr(self::words($value), 0, 4000), ['editable' => false]);
        }
        if ($type === 'boolean') {
            if ($before !== null) {
                $before = self::words((bool) $before);
            }
            return Fields::make($name, $label, 'choice', $before, self::words((bool) $value), ['options' => [['value' => 'yes', 'label' => 'Yes'], ['value' => 'no', 'label' => 'No']]]);
        }
        if (isset($schema['enum'])) {
            $options = array_map(fn (mixed $option) => ['value' => (string) $option, 'label' => self::label((string) $option, [])], array_values(array_filter($schema['enum'], 'is_scalar')));
            return Fields::make($name, $label, 'choice', $before, (string) $value, ['options' => $options]);
        }
        if ($type === 'integer') {
            return Fields::make($name, $label, 'number', $before, (int) $value, ['minimum' => $schema['minimum'] ?? 0, 'maximum' => $schema['maximum'] ?? 999_999_999, ...$more]);
        }
        if (($schema['format'] ?? '') === 'date') {
            return Fields::make($name, $label, 'date', $before, (string) $value, $more);
        }
        $kind = 'text';
        if (mb_strlen((string) $value) > self::LONG || str_contains((string) $value, "\n")) {
            $kind = 'longText';
        }
        if ($before !== null) {
            $before = mb_substr(self::words($before), 0, 4000);
        }
        return Fields::make($name, $label, $kind, $before, Fields::plain((string) $value), $more);
    }

    /** One field for each value that would be sent. before is what the business system holds now, by field name. */
    public static function fields(array $schema, array $input, array $before = []): array
    {
        $known = (array) ($schema['properties'] ?? []);
        $required = (array) ($schema['required'] ?? []);
        $missing = array_diff($required, array_keys($input));
        if ($missing) {
            throw new Refusal('Give also: ' . implode(', ', $missing) . '.');
        }
        $unknown = array_diff(array_keys($input), array_keys($known));
        if ($known && $unknown) {
            throw new Refusal('This action has no ' . implode(', ', $unknown) . '. It takes: ' . implode(', ', array_keys($known)) . '.');
        }
        $now = array_combine(array_map([self::class, 'key'], array_keys($before)), array_values($before));
        return array_map(fn (string $name) => self::field($name, (array) ($known[$name] ?? []), $input[$name], $now[self::key($name)] ?? null, in_array($name, $required, true)), array_values(array_filter(array_map('strval', array_keys($input)), fn (string $name) => !self::isID($name))));
    }

    /** The approved values in the types of the action. What the person left as it was is sent as it was, with its markup. */
    public static function input(array $schema, array $input, array $values): array
    {
        $known = (array) ($schema['properties'] ?? []);
        foreach ($input as $name => $given) {
            if (!array_key_exists($name, $values) || is_array($given) || self::isID((string) $name)) {
                continue;
            }
            $value = $values[$name];
            if ((string) $value === self::words($given)) {
                continue;
            }
            $input[$name] = self::typed((array) ($known[$name] ?? []), $value, (string) $name);
        }
        return $input;
    }

    private static function typed(array $schema, string|int $value, string $name): mixed
    {
        $type = self::type($schema);
        if ($type === 'boolean') {
            return $value === 'yes';
        }
        if ($type === 'integer') {
            return (int) $value;
        }
        if ($type === 'number') {
            $number = str_replace(',', '.', (string) $value);
            if (!is_numeric($number)) {
                throw new Refusal(self::label($name, $schema) . ': write a number');
            }
            return (float) $number;
        }
        return $value;
    }

    /** The things that a thing holds, by what they are, such as the customer and the service of an appointment. @return array<string, string> */
    private static function parts(array $data, string $name = '', int $depth = 0): array
    {
        $found = [];
        foreach ($data as $key => $part) {
            if (!is_array($part)) {
                continue;
            }
            $label = $name;
            if (is_string($key)) {
                $label = self::label($key, []);
            }
            $words = self::nameOf($part);
            if ($words !== '' && $label !== '' && !array_is_list($part)) {
                $found[$label] ??= $words;
            }
            if ($depth < 3) {
                $found += self::parts($part, $label, $depth + 1);
            }
        }
        return $found;
    }

    /** What the person should recognize: who and what the change is about, one line for each. This part of a card never reaches the model. */
    public static function about(array $now): array
    {
        $order = array_flip(self::FIRST);
        $simple = array_filter($now, fn (mixed $value, string|int $name) => is_scalar($value) && !is_bool($value) && (string) $value !== '' && isset($order[self::key((string) $name)]), ARRAY_FILTER_USE_BOTH);
        uksort($simple, fn (string|int $left, string|int $right) => $order[self::key((string) $left)] <=> $order[self::key((string) $right)]);
        $lines = [];
        foreach ($simple as $name => $value) {
            $lines[self::label((string) $name, [])] = mb_strimwidth(self::words($value), 0, 200, '…');
        }
        $lines += self::parts($now);
        $lines = array_slice($lines, 0, self::MOST_ABOUT, true);
        return array_map(fn (string $label, string $value) => ['label' => $label, 'value' => $value], array_keys($lines), $lines);
    }

    /** A thing in a few words: its name, else its title, else nothing. */
    public static function nameOf(array $thing): string
    {
        $known = array_combine(array_map([self::class, 'key'], array_map('strval', array_keys($thing))), array_values($thing));
        $name = trim(($known['firstname'] ?? '') . ' ' . ($known['lastname'] ?? ''));
        foreach (['customername', 'clientname', 'fullname', 'name', 'title', 'displayname', 'label', 'code', 'email'] as $key) {
            if ($name === '' && is_scalar($known[$key] ?? null)) {
                $name = trim((string) $known[$key]);
            }
        }
        return Fields::plain($name);
    }

    /** customerId is the customer. */
    public static function thing(string $name): string
    {
        return self::label((string) preg_replace('/(_ids?|I[Dd]s?|^ids?)$/', '', $name), []);
    }
}
