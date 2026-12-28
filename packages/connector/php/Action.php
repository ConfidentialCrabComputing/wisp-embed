<?php

namespace Wisp\Embed;

/** One thing that a platform or one of its extensions declares: what it does, what it takes, and how to run it. */
final class Action
{
    /** What is meant for the model's own screens or tools, and not for a person who works. */
    private const HIDDEN_NAMES = '/(^mcp-adapter\/|-app$)/';

    /**
     * @param array $schema The JSON schema of the input, empty when it takes none
     * @param \Closure(array): mixed $run Throws a Refusal, in words that the person may read
     * @param \Closure(array): bool $may Whether the signed-in person may run it with this input
     * @param null|\Closure(array, array): array{string, array} $undo The action and the input that take it back, from its input and its result
     */
    public function __construct(
        public readonly string $name,
        public readonly string $label,
        public readonly string $about,
        public readonly string $source,
        public readonly array $schema,
        public readonly bool $isRead,
        public readonly \Closure $run,
        public readonly \Closure $may,
        public readonly ?\Closure $undo = null,
        /** The connector has a better card for it, so it starts turned off. */
        public readonly bool $isCovered = false,
        /** It writes to someone or starts something, so putting the former value back would not take it back. */
        public readonly bool $isFinal = false,
        /** What it is about, when its name does not say it. */
        public readonly string $thing = '',
    ) {
    }

    public static function isForModels(string $name): bool
    {
        return preg_match(self::HIDDEN_NAMES, $name) === 1;
    }

    /** What is on before the owner chooses: everything that neither touches money, access or settings nor destroys. */
    public function isUsual(): bool
    {
        return !$this->isCovered && !ActionCard::isRisky($this->name);
    }

    /** The part of the name before the slash: whose action it is. */
    public function space(): string
    {
        return (string) strtok($this->name, '/');
    }
}
