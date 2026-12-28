<?php

namespace Wisp\Embed;

/*
 * Takes out what says who a person is, before an answer of the business
 * system reaches the model. Names, addresses and the notes that people
 * write are recognized by the name of their field, e-mails and phone
 * numbers also inside any text. The IDs stay, so that the model can still
 * say which one it means. A field that no rule knows can hold a name: the
 * owner turns the action off when it does.
 */
final class Contacts
{
    public const HIDDEN = '[hidden]';
    private const ALWAYS = '/(email|phone|mobile|telephone|address|street|postcode|postalcode|zipcode|birth|iban|password|passwd|token|secret|apikey|username|userlogin|^login$|^ip$|ipaddress|^city$|^company$|^tel$|^vat)/';
    private const NAMES = '/^(first|last|full|display|nick|given|family|user|customer|client|billing|shipping|guest|attendee|author|contact|donor|student|subscriber|member|recipient|sender|reviewer)(first|last|full)?name$|^(author|reviewer|surname|recipient|attendee)$/';
    private const NOTES = '/(notes?|messages?|remarks?|memo|reason|observations?|instructions|diagnosis|medical\w*|private\w*|internal\w*)$/';
    /** A thing that has one of these is a person, so its name is the one of a person. */
    private const PERSON_FIELDS = '/^(email|emailaddress|phone|phonenumber|mobile|firstname|lastname|surname|birthday|birthdate)$/';
    private const PEOPLE = '/(customer|client|contact|attendee|subscriber|donor|student|member|guest|buyer|user|author|person|people|lead|patient)s?$/';
    private const EMAIL = '/[^\s@<>"\']+@[^\s@<>"\']+\.[a-z]{2,}/iu';
    private const PHONE = '/(?<![\w-])(?:\+\d{1,3}[\s.-]?|0)\d(?:[\s.-]?\d){7,11}(?![\w-])/';

    private static function key(string $key): string
    {
        return strtolower((string) preg_replace('/[^a-z]/i', '', $key));
    }

    private static function isHidden(string $key, bool $isPerson): bool
    {
        return preg_match(self::ALWAYS, $key) === 1 || preg_match(self::NAMES, $key) === 1 || preg_match(self::NOTES, $key) === 1 || ($isPerson && in_array($key, ['name', 'title', 'label'], true));
    }

    /** about names what the data is about, such as list-customers, so that the "name" in it is known to be the one of a person. */
    public static function hide(mixed $data, string $about = ''): mixed
    {
        $isPerson = preg_match(self::PEOPLE, self::key($about)) === 1;
        if ($isPerson && is_string($data)) {
            return self::HIDDEN;
        }
        return self::walk($data, $isPerson);
    }

    private static function walk(mixed $data, bool $isPerson): mixed
    {
        if (is_object($data)) {
            $data = json_decode((string) json_encode($data), true);
        }
        if (is_string($data)) {
            return preg_replace([self::EMAIL, self::PHONE], self::HIDDEN, $data);
        }
        if (!is_array($data)) {
            return $data;
        }
        $isPerson = $isPerson || preg_grep(self::PERSON_FIELDS, array_map(fn (string|int $name) => self::key((string) $name), array_keys($data))) !== [];
        $shown = [];
        foreach ($data as $name => $value) {
            $key = self::key((string) $name);
            $isEmpty = $value === null || $value === '' || $value === [];
            if (is_string($name) && !$isEmpty && !is_bool($value) && self::isHidden($key, $isPerson)) {
                $shown[$name] = self::HIDDEN;
                continue;
            }
            $shown[$name] = self::walk($value, $isPerson || preg_match(self::PEOPLE, $key) === 1);
        }
        return $shown;
    }

    /** Refuses values that hold what was hidden: writing them back would erase the real ones. */
    public static function mustBeKnown(mixed $input): void
    {
        if (str_contains((string) json_encode($input), self::HIDDEN)) {
            throw new Refusal('A value marked ' . self::HIDDEN . ' cannot be written back. Leave that field out, or use what the person gave you.');
        }
    }
}
