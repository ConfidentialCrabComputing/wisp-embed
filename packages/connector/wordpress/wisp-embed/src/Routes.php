<?php

namespace Wisp\Embed;

use WP_REST_Request;
use WP_REST_Response;

/*
 * The connector contract over the REST API of WordPress. The staff routes
 * use the person's own WordPress session, which the REST API accepts only
 * with a nonce of this site; the shop then checks the rights of that person
 * for each product.
 */
final class Routes
{
    private const SPACE = 'wisp/v1';
    private const STATUS = ['notAllowed' => 403, 'tooManyRequests' => 429, 'proposalNotFound' => 404, 'entryNotFound' => 404, 'disconnected' => 410];

    public static function register(): void
    {
        add_action('rest_api_init', [self::class, 'routes']);
    }

    /** The staff Assistant speaks of the whole shop, so it is for people who may edit all of it. */
    public static function maySee(): bool
    {
        if (!Site::isShop()) {
            return current_user_can('edit_others_posts');
        }
        return current_user_can('edit_products') && current_user_can('edit_others_products');
    }

    private static function staff(string $method, string $path, callable $answer): void
    {
        register_rest_route(self::SPACE, $path, ['methods' => $method, 'permission_callback' => [self::class, 'maySee'], 'callback' => fn (WP_REST_Request $request) => self::answered(function () use ($request, $answer) {
            self::mustBeConnected();
            return $answer($request, self::arguments($request));
        })]);
    }

    /** A page that was open before the shop was disconnected stops here too. */
    private static function mustBeConnected(): void
    {
        if (!Connection::current()) {
            throw new Refusal('disconnected');
        }
    }

    private static function open(string $method, string $path, callable $answer): void
    {
        register_rest_route(self::SPACE, $path, ['methods' => $method, 'permission_callback' => '__return_true', 'callback' => fn (WP_REST_Request $request) => self::answered(function () use ($request, $answer) {
            self::mustBeConnected();
            if ($request->get_method() === 'POST' && $request->get_header('origin') !== Connection::siteOrigin()) {
                throw new Refusal('forbidden');
            }
            $kind = 'read';
            if ($request->get_route() === '/' . self::SPACE . '/public/requests') {
                $kind = 'send';
            }
            Visitors::limit($kind);
            return $answer($request, self::arguments($request));
        })]);
    }

    private static function arguments(WP_REST_Request $request): array
    {
        $body = $request->get_json_params();
        return (array) ($body['arguments'] ?? []);
    }

    private static function answered(callable $answer): WP_REST_Response
    {
        $response = new WP_REST_Response();
        try {
            $response->set_data($answer());
        } catch (Refusal $refusal) {
            $response->set_status(self::STATUS[$refusal->getMessage()] ?? 422);
            $response->set_data(['error' => $refusal->getMessage()]);
        }
        $response->header('Cache-Control', 'no-store');
        return $response;
    }

    private static function read(string $tool, array $arguments): array
    {
        if ($tool === 'readActions' || $tool === 'useAction') {
            return Actions::read($tool, $arguments);
        }
        if ($tool === 'readActivity') {
            return Proposals::activity();
        }
        if (!Site::isShop()) {
            throw new Refusal("No tool named $tool");
        }
        return Shop::read($tool, $arguments);
    }

    public static function routes(): void
    {
        $id = '(?P<id>[0-9a-f-]{36})';
        $name = '(?P<name>[A-Za-z]{1,64})';
        self::staff('POST', '/session', fn () => ['pass' => Connection::staffPass(get_current_user_id())]);
        self::staff('GET', '/attention', fn () => ['attention' => Shop::attention()]);
        self::staff('POST', "/tools/$name", fn (WP_REST_Request $request, array $arguments) => self::read($request['name'], $arguments));
        self::staff('POST', '/proposals', fn (WP_REST_Request $request, array $arguments) => Proposals::propose((string) $request->get_json_params()['tool'], $arguments));
        self::staff('GET', "/proposals/$id", fn (WP_REST_Request $request) => Proposals::show($request['id']));
        self::staff('POST', "/proposals/$id/apply", fn (WP_REST_Request $request) => Proposals::apply($request['id'], (array) ($request->get_json_params()['values'] ?? [])));
        self::staff('POST', "/proposals/$id/again", fn (WP_REST_Request $request) => Proposals::again($request['id']));
        self::staff('POST', "/proposals/$id/refuse", fn (WP_REST_Request $request) => Proposals::refuse($request['id']));
        self::staff('GET', '/log', fn () => ['log' => Proposals::entries()]);
        self::staff('POST', "/log/$id/undo", fn (WP_REST_Request $request) => Proposals::undo($request['id']));
        self::open('GET', '/public/alive', fn () => []);
        register_rest_route(self::SPACE, '/shown', ['methods' => 'GET', 'permission_callback' => '__return_true', 'callback' => [self::class, 'shown']]);
        register_rest_route(self::SPACE, '/content', ['methods' => 'GET', 'permission_callback' => '__return_true', 'callback' => [self::class, 'content']]);
        if (!Site::isShop()) {
            return;
        }
        self::open('POST', '/public/tools/readStock', fn (WP_REST_Request $request, array $arguments) => Storefront::stock($arguments));
        self::open('POST', "/public/cards/$name", fn (WP_REST_Request $request, array $arguments) => Visitors::card($request['name'], $arguments, (string) ($request->get_json_params()['locale'] ?? 'en')));
        self::open('POST', '/public/requests', fn (WP_REST_Request $request) => ['done' => Visitors::request($request->get_json_params())]);
    }

    /** Whether visitors see the Assistant, which anybody can see on the site, readable by the Console. */
    public static function shown(): WP_REST_Response
    {
        $isConnected = Connection::current() !== null;
        $response = new WP_REST_Response(['shown' => $isConnected && Connection::isShown(), 'previewed' => $isConnected && !Connection::isShown()]);
        $response->header('Access-Control-Allow-Origin', WISP_EMBED_CONSOLE);
        $response->header('Cache-Control', 'no-store');
        return $response;
    }

    /** Public pages only, readable by the Console, which sends them to the Knowledge Base. */
    public static function content(): WP_REST_Response
    {
        $response = self::answered(function (): array {
            $known = get_transient('wispRateContent');
            if (!is_array($known)) {
                $known = Shop::content();
                set_transient('wispRateContent', $known, 5 * MINUTE_IN_SECONDS);
            }
            return $known;
        });
        remove_filter('rest_pre_serve_request', 'rest_send_cors_headers');
        $response->header('Access-Control-Allow-Origin', WISP_EMBED_CONSOLE);
        $response->header('Vary', 'Origin');
        return $response;
    }
}
