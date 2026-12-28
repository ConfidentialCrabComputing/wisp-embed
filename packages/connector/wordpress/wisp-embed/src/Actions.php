<?php

namespace Wisp\Embed;

use WP_Ability;

/*
 * What the other extensions of this WordPress let the Assistant do. They
 * declare it in the registry of WordPress, the Abilities API, and the owner
 * chooses on the Wisp page which ones are on.
 */
final class Actions implements Change
{
    private const OPTION = 'wispActions';
    /** The connector already has better cards for these, or they show the buyers. */
    private const COVERED = '/^woocommerce\/(product-(create|update|delete)|products-query|coupons?-|orders-query|order-(add-note|update-status|update|create|send-email)|customers-query|get-agent|run-agent|store-settings)/';

    private static ?ActionEngine $engine = null;

    /** The name of the extension that declared an action, as its owner knows it. */
    private static function source(string $name): string
    {
        $space = strtok($name, '/');
        if ($space === 'wisp-embed') {
            return 'Pages and comments';
        }
        if ($space === 'core') {
            return 'WordPress';
        }
        foreach (get_option('active_plugins', []) as $file) {
            $data = get_file_data(WP_PLUGIN_DIR . "/$file", ['name' => 'Plugin Name', 'domain' => 'Text Domain']);
            $folder = dirname($file);
            if ($folder === $space || $data['domain'] === $space || str_starts_with($folder, $space) || str_starts_with($space, $folder) || ActionCard::key($data['name']) === ActionCard::key($space)) {
                return $data['name'];
            }
        }
        return ucwords(str_replace('-', ' ', (string) $space));
    }

    private static function run(WP_Ability $ability, array $input): mixed
    {
        $given = $input;
        if (!$ability->get_input_schema()) {
            $given = null;
        }
        $result = $ability->execute($given);
        if (is_wp_error($result)) {
            throw new Refusal(Contacts::hide(Fields::plain($result->get_error_message())));
        }
        return $result;
    }

    private static function may(WP_Ability $ability, array $input): bool
    {
        $given = $input;
        if (!$ability->get_input_schema()) {
            $given = null;
        }
        return $ability->check_permissions($given) === true;
    }

    /** @return array<string, Action> */
    private static function all(): array
    {
        if (!function_exists('wp_get_abilities')) {
            return [];
        }
        $actions = [];
        foreach (wp_get_abilities() as $name => $ability) {
            if (Action::isForModels($name)) {
                continue;
            }
            $meta = $ability->get_meta();
            $undo = $meta['wispUndo'] ?? null;
            if ($undo) {
                $undo = \Closure::fromCallable($undo);
            }
            $actions[$name] = new Action($name, $ability->get_label(), $ability->get_description(), self::source($name), (array) $ability->get_input_schema(), ($meta['annotations']['readonly'] ?? null) === true, fn (array $input) => self::run($ability, $input), fn (array $input) => self::may($ability, $input), $undo, preg_match(self::COVERED, $name) === 1);
        }
        return $actions;
    }

    private static function engine(): ActionEngine
    {
        self::$engine ??= new ActionEngine(self::all(), fn (Action $action) => (bool) (((array) get_option(self::OPTION, []))[$action->name] ?? $action->isUsual()));
        return self::$engine;
    }

    public static function choices(): array
    {
        return self::engine()->choices();
    }

    /** @param string[] $on */
    public static function choose(array $on): void
    {
        update_option(self::OPTION, self::engine()->chosen($on), false);
    }

    public static function read(string $tool, array $arguments): array
    {
        return self::engine()->read($tool, $arguments);
    }

    public static function mustHave(string $tool, array $subject): void
    {
        if (!Routes::maySee()) {
            throw new Refusal('notAllowed');
        }
        self::engine()->mustHave($subject);
    }

    public static function prepare(string $tool, array $arguments): array
    {
        return self::engine()->prepare($arguments);
    }

    public static function lock(array $subject): void
    {
    }

    public static function fingerprint(string $tool, array $subject): string
    {
        return self::engine()->fingerprint($subject);
    }

    public static function write(string $tool, array $arguments, array $values): array
    {
        return self::engine()->write($arguments, $values);
    }

    public static function finish(string $tool, array $arguments, array $values, array $applied): string
    {
        return $applied['summary'];
    }

    public static function undo(string $tool, array $inverse, string $since): void
    {
        self::engine()->undo($inverse);
    }
}
