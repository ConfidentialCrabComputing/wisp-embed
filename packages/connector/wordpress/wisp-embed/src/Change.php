<?php

namespace Wisp\Embed;

/*
 * One family of changes, such as the ones of an order. Proposals keeps the
 * cards, the log and the transaction. A family knows what its changes show,
 * depend on and write. $subject names what a change is about: the arguments
 * of the card, or what the change says it wrote.
 */
interface Change
{
    /** Refuses a person who may not make this change. */
    public static function mustHave(string $tool, array $subject): void;

    /** What the card shows, from the shop as it is now. */
    public static function prepare(string $tool, array $arguments): array;

    /** Locks the subject until the end of the transaction, so that everything read after it is the latest. */
    public static function lock(array $subject): void;

    /** What a change depends on. Only this makes its card out of date. */
    public static function fingerprint(string $tool, array $subject): string;

    /** Writes the approved values. Gives a sentence for the log, and what undoing needs, or null when nothing can take it back. */
    public static function write(string $tool, array $arguments, array $values): array;

    /** Does what must wait until everything is stored, such as an e-mail. Gives the sentence for the log, now that it is known. */
    public static function finish(string $tool, array $arguments, array $values, array $applied): string;

    public static function undo(string $tool, array $inverse, string $since): void;
}
