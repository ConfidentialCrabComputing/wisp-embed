<?php

namespace Wisp\Embed;

/** Everything that the Assistant of the team may do here: the actions of the shop and those that other modules declare. */
final class Actions
{
    private const SETTING = 'WISP_ACTIONS';

    private static ?ActionEngine $engine = null;

    public static function engine(): ActionEngine
    {
        self::$engine ??= new ActionEngine([...ShopActions::all(), ...DeclaredTools::all()], fn (Action $action) => (bool) ((Store::setting(self::SETTING) ?? [])[$action->name] ?? $action->isUsual()));
        return self::$engine;
    }

    /** @param string[] $on */
    public static function choose(array $on): void
    {
        Store::keep(self::SETTING, self::engine()->chosen($on));
    }
}
