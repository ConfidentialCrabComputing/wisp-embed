<?php

namespace Wisp\Embed;

/** The fields of a card: how each kind is made, checked and put in words. It knows no platform: the one that uses it sets its currency. */
final class Fields
{
    public static string $currency = '€';

    public static function make(string $name, string $label, string $kind, mixed $before, mixed $value, array $more = []): array
    {
        return ['name' => $name, 'label' => $label, 'kind' => $kind, 'before' => $before, 'value' => $value, 'editable' => true, ...$more];
    }

    public static function price(string $name, string $label, ?string $before, mixed $value, array $more = []): array
    {
        if ($before === '') {
            $before = null;
        }
        return self::make($name, $label, 'price', $before, self::amount($label, $value), ['unit' => self::$currency, ...$more]);
    }

    public static function day(string $name, string $label, ?string $before, mixed $given): array
    {
        $field = self::make($name, $label, 'date', $before, '', ['optional' => true]);
        return [...$field, 'value' => self::date($field, trim((string) $given))];
    }

    /** An amount as a shop stores it. "1,290" is refused, since it means 1290 to some and 1.29 to others. */
    public static function amount(string $label, mixed $given): string
    {
        $text = trim((string) $given);
        if (!preg_match('/^\d{1,7}([.,]\d{1,2})?$/', $text) || (float) str_replace(',', '.', $text) <= 0) {
            throw new Refusal("$label: write an amount such as 1290 or 19.90");
        }
        return number_format((float) str_replace(',', '.', $text), self::decimals($text), '.', '');
    }

    /** 19.9 is stored and shown as 19.90, and 1290 stays as it is. */
    private static function decimals(string $text): int
    {
        if (strpbrk($text, '.,') === false) {
            return 0;
        }
        return 2;
    }

    private static function date(array $field, string $given): string
    {
        $day = \DateTimeImmutable::createFromFormat('!Y-m-d', $given);
        if ($given !== '' && (!$day || $day->format('Y-m-d') !== $given)) {
            throw new Refusal("{$field['label']}: write the date as 2027-01-31, or leave it empty");
        }
        return $given;
    }

    /** One line of a list: the person only decides whether it is in. Left out, its value is empty. */
    private static function ticked(array $field, mixed $given): string|int
    {
        if ($given === '' || ($given === null && $field['tick'] === 'out')) {
            return '';
        }
        return $field['value'];
    }

    public static function checked(array $field, array $values): string|int
    {
        $given = $field['value'];
        if (isset($field['tick'])) {
            return self::ticked($field, $values[$field['name']] ?? null);
        }
        if ($field['editable']) {
            $given = $values[$field['name']] ?? $given;
        }
        if (($field['optional'] ?? false) && trim((string) $given) === '') {
            return '';
        }
        if ($field['kind'] === 'price') {
            return self::amount($field['label'], $given);
        }
        if ($field['kind'] === 'date') {
            return self::date($field, trim((string) $given));
        }
        if ($field['kind'] === 'number') {
            if (filter_var($given, FILTER_VALIDATE_INT) === false || (int) $given < $field['minimum'] || (int) $given > $field['maximum']) {
                throw new Refusal("{$field['label']}: {$field['minimum']} to {$field['maximum']}");
            }
            return (int) $given;
        }
        $text = self::plain((string) $given);
        if ($text === '' || mb_strlen($text) > 4000 || (isset($field['options']) && !in_array($text, array_column($field['options'], 'value'), true))) {
            throw new Refusal("{$field['label']}: fill this in");
        }
        return $text;
    }

    /** What a person typed, without markup. */
    public static function plain(string $text): string
    {
        return trim(strip_tags(mb_convert_encoding($text, 'UTF-8', 'UTF-8')));
    }

    private static function wording(array $field, mixed $value): string
    {
        if ($value === null || $value === '') {
            return '—';
        }
        $option = current(array_filter($field['options'] ?? [], fn (array $entry) => $entry['value'] === $value));
        return trim(($option['label'] ?? (string) $value) . ' ' . ($field['unit'] ?? ''));
    }

    /** What the approved values change, in words for the log. */
    public static function changes(array $fields, array $values): array
    {
        $changes = [];
        foreach ($fields as $field) {
            $value = $values[$field['name']];
            $isLeftOut = isset($field['tick']) && $value === '';
            if ($field['kind'] !== 'longText' && !$isLeftOut && ($field['before'] ?? '') !== $value) {
                $changes[] = ['label' => $field['label'], 'before' => self::wording($field, $field['before']), 'after' => self::wording($field, $value)];
            }
        }
        return $changes;
    }
}
