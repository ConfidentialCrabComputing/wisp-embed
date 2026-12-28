<?php

namespace Wisp\Embed;

use Context;

/** The connector contract. The staff routes run in the back office, in the session of the employee; the public ones on the shop. */
final class API
{
    private const STATUS = ['notAllowed' => 403, 'forbidden' => 403, 'proposalNotFound' => 404, 'entryNotFound' => 404, 'notFound' => 404, 'disconnected' => 410];
    private const LOW_STOCK = 3;

    /** Answers one request and ends it. */
    public static function answer(callable $work, array $headers = []): never
    {
        $status = 200;
        try {
            $body = $work();
        } catch (Refusal $refusal) {
            $status = self::STATUS[$refusal->getMessage()] ?? 422;
            $body = ['error' => $refusal->getMessage()];
        } catch (\Throwable $error) {
            \PrestaShopLogger::addLog('Wisp: ' . $error->getMessage() . ' ' . basename($error->getFile()) . ':' . $error->getLine(), 3);
            $status = 500;
            $body = ['error' => 'failed'];
        }
        http_response_code($status);
        foreach (['Content-Type' => 'application/json', 'Cache-Control' => 'no-store', ...$headers] as $name => $value) {
            header("$name: $value");
        }
        echo json_encode($body, JSON_INVALID_UTF8_SUBSTITUTE);
        exit;
    }

    private static function body(): array
    {
        return (array) json_decode((string) file_get_contents('php://input'), true);
    }

    private static function mustBeConnected(): void
    {
        if (!Connection::current()) {
            throw new Refusal('disconnected');
        }
    }

    public static function staff(string $route): array
    {
        self::mustBeConnected();
        $body = self::body();
        $arguments = (array) ($body['arguments'] ?? []);
        $parts = explode('/', trim($route, '/'));
        $isPost = $_SERVER['REQUEST_METHOD'] === 'POST';
        if ($isPost && ($_SERVER['HTTP_X_WISP_STAFF'] ?? '') !== '1') {
            throw new Refusal('forbidden');
        }
        return match ([$isPost, $parts[0], count($parts), $parts[2] ?? '']) {
            [true, 'session', 1, ''] => ['pass' => Connection::staffPass((int) Context::getContext()->employee->id)],
            [false, 'attention', 1, ''] => ['attention' => self::attention()],
            [true, 'tools', 2, ''] => self::read($parts[1], $arguments),
            [true, 'proposals', 1, ''] => Proposals::propose((string) ($body['tool'] ?? ''), $arguments),
            [false, 'proposals', 2, ''] => Proposals::show($parts[1]),
            [true, 'proposals', 3, 'apply'] => Proposals::apply($parts[1], (array) ($body['values'] ?? [])),
            [true, 'proposals', 3, 'again'] => Proposals::again($parts[1]),
            [true, 'proposals', 3, 'refuse'] => Proposals::refuse($parts[1]),
            [false, 'log', 1, ''] => ['log' => Proposals::entries()],
            [true, 'log', 3, 'undo'] => Proposals::undo($parts[1]),
            default => throw new Refusal('notFound'),
        };
    }

    private static function read(string $tool, array $arguments): array
    {
        if ($tool === 'readActivity') {
            return Proposals::activity();
        }
        if ($tool === 'readActions' || $tool === 'useAction') {
            return Actions::engine()->read($tool, $arguments);
        }
        throw new Refusal("No tool named $tool");
    }

    public static function shop(string $route): array
    {
        $isPost = $_SERVER['REQUEST_METHOD'] === 'POST';
        if ($isPost && ($_SERVER['HTTP_ORIGIN'] ?? '') !== Connection::siteOrigin()) {
            throw new Refusal('forbidden');
        }
        self::mustBeConnected();
        $body = self::body();
        $change = function (string $name) use ($body): array {
            Basket::$name($body);
            return Basket::state();
        };
        return match ([$isPost, trim($route, '/')]) {
            [false, 'public/alive'] => [],
            [true, 'public/tools/readStock'] => Storefront::stock((array) ($body['arguments'] ?? [])),
            [true, 'cart/read'] => Basket::state(),
            [true, 'cart/add'] => $change('add'),
            [true, 'cart/set'] => $change('set'),
            [true, 'cart/coupon'] => $change('coupon'),
            default => throw new Refusal('notFound'),
        };
    }

    /** What waits, computed by the shop and not by the model. */
    private static function attention(): array
    {
        $found = [];
        $language = (int) Context::getContext()->language->id;
        $prefix = _DB_PREFIX_;
        if (Rights::may('AdminOrders', 'READ')) {
            $paid = (int) \Configuration::get('PS_OS_PAYMENT');
            $preparing = (int) \Configuration::get('PS_OS_PREPARATION');
            $waiting = (int) (Store::rows("SELECT COUNT(*) AS orders FROM {$prefix}orders WHERE current_state IN ($paid, $preparing)")[0]['orders'] ?? 0);
            if ($waiting > 0) {
                $found[] = ['key' => 'toShip', 'tone' => 'warning', 'title' => "Orders to prepare: $waiting", 'detail' => 'They are paid or in preparation.', 'question' => 'Show me the orders to prepare, and prepare what comes next for each.'];
            }
        }
        if (Rights::may('AdminProducts', 'READ')) {
            $rows = Store::rows("SELECT p.id_product, l.name, q.quantity FROM {$prefix}product_shop p JOIN {$prefix}product_lang l ON l.id_product = p.id_product AND l.id_lang = $language AND l.id_shop = p.id_shop JOIN {$prefix}stock_available q ON q.id_product = p.id_product AND q.id_product_attribute = 0 WHERE p.active = 1 AND p.id_shop = " . (int) Context::getContext()->shop->id . ' AND q.quantity <= ' . self::LOW_STOCK . ' ORDER BY q.quantity LIMIT 10');
            foreach ($rows as $row) {
                $left = max(0, (int) $row['quantity']);
                $tone = 'plain';
                if ($left === 0) {
                    $tone = 'warning';
                }
                $found[] = ['key' => "stock-{$row['id_product']}", 'tone' => $tone, 'title' => "{$row['name']}: $left in stock", 'detail' => 'It is on the site.', 'question' => "What should we do about {$row['name']}?"];
            }
        }
        return $found;
    }
}
