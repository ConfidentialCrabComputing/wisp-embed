<?php

namespace Wisp\Embed;

use Module;
use ReflectionClass;
use ReflectionMethod;

/*
 * What the other modules of this PrestaShop declare that an assistant may
 * do. They mark a method with the attribute PsMcpTool of the module
 * ps_mcp_server, with its input and whether it only reads. Nothing here
 * calls that server: the method runs in this shop, after the rights of the
 * employee on the screen that the action is about were checked.
 */
final class DeclaredTools
{
    private const TOOL = 'PrestaShop\\Module\\PsMcpServer\\Server\\Attributes\\PsMcpTool';
    private const SCHEMA = 'PrestaShop\\Module\\PsMcpServer\\Server\\Attributes\\PsMcpSchema';
    /** The connector has a better card for these. */
    private const COVERED = '/\/(get_products?|get_product_by_id|search_product|get_orders|get_order_by_id|get_order_details|get_cart_rules?|get_cart_rule_by_id|update_product_by_id|update_stock_by_\w+|create_cart_rule|create_specific_price|update_order_\w+)$/';
    /** The screen whose rights an action needs, by a word of its name. */
    private const SCREENS = ['order' => 'AdminOrders', 'refund' => 'AdminOrders', 'cart_rule' => 'AdminCartRules', 'discount' => 'AdminCartRules', 'customer' => 'AdminCustomers', 'subscriber' => 'AdminCustomers', 'cms' => 'AdminCmsContent', 'product' => 'AdminProducts', 'stock' => 'AdminProducts', 'inventory' => 'AdminProducts', 'categor' => 'AdminCategories', 'manufacturer' => 'AdminManufacturers', 'supplier' => 'AdminSuppliers', 'carrier' => 'AdminCarriers', 'sales' => 'AdminStats', 'revenue' => 'AdminStats', 'seo' => 'AdminMeta'];

    /** @return array<string, Action> */
    public static function all(): array
    {
        $actions = [];
        $server = Module::getInstanceByName('ps_mcp_server');
        if (!$server || !class_exists(self::TOOL)) {
            return $actions;
        }
        foreach (Module::getModulesInstalled() as $installed) {
            $module = Module::getInstanceByName($installed['name']);
            if (!$module || !$module->active || !method_exists($module, 'isMcpCompliant') || !$module->isMcpCompliant()) {
                continue;
            }
            foreach (self::classes($module->name) as $class) {
                foreach ((new ReflectionClass($class))->getMethods(ReflectionMethod::IS_PUBLIC) as $method) {
                    $action = self::action($module, $class, $method);
                    if ($action) {
                        $actions[$action->name] = $action;
                    }
                }
            }
        }
        return $actions;
    }

    /** @return string[] The classes of a module that declare a tool. */
    private static function classes(string $name): array
    {
        $folder = _PS_MODULE_DIR_ . "$name/src";
        if (!is_dir($folder)) {
            return [];
        }
        $found = [];
        foreach (new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($folder, \FilesystemIterator::SKIP_DOTS)) as $file) {
            if ($file->getExtension() !== 'php') {
                continue;
            }
            $text = (string) file_get_contents($file->getPathname());
            if (!str_contains($text, '#[PsMcpTool(') || !preg_match('/^namespace\s+([\w\\\\]+);/m', $text, $space) || !preg_match('/^(?:final\s+)?class\s+(\w+)/m', $text, $class)) {
                continue;
            }
            if (class_exists("$space[1]\\$class[1]")) {
                $found[] = "$space[1]\\$class[1]";
            }
        }
        return $found;
    }

    private static function action(Module $module, string $class, ReflectionMethod $method): ?Action
    {
        try {
            $declared = ($method->getAttributes(self::TOOL)[0] ?? null)?->getArguments();
            $schema = ($method->getAttributes(self::SCHEMA)[0] ?? null)?->getArguments() ?? [];
        } catch (\Throwable) {
            return null;
        }
        if (!$declared || !isset($declared['name'])) {
            return null;
        }
        $name = "{$module->name}/{$declared['name']}";
        $properties = (array) ($schema['properties'] ?? []);
        $required = [];
        foreach ($method->getParameters() as $parameter) {
            $properties[$parameter->getName()] ??= ['type' => 'string'];
            if (!$parameter->isOptional()) {
                $required[] = $parameter->getName();
            }
        }
        $label = (string) ($declared['title'] ?? ucfirst(str_replace('_', ' ', $declared['name'])));
        $isRead = ($declared['annotations']->readOnlyHint ?? null) === true;
        return new Action($name, $label, (string) ($declared['description'] ?? ''), $module->displayName, ['type' => 'object', 'properties' => $properties, 'required' => $required], $isRead, fn (array $input) => self::run($class, $method->getName(), $input), fn (array $input) => self::may($declared['name'], $isRead), null, preg_match(self::COVERED, $name) === 1, !$isRead);
    }

    /** An action about no known screen is for the owner only. */
    private static function may(string $name, bool $isRead): bool
    {
        $right = 'UPDATE';
        if (preg_match('/(^|_)(create|add|generate|install|duplicate)(_|$)/', $name)) {
            $right = 'CREATE';
        }
        if (preg_match('/(^|_)(delete|remove|clear|purge)(_|$)/', $name)) {
            $right = 'DELETE';
        }
        if ($isRead) {
            $right = 'READ';
        }
        foreach (self::SCREENS as $word => $screen) {
            if (str_contains($name, $word)) {
                return Rights::may($screen, $right);
            }
        }
        return Rights::isOwner();
    }

    private static function run(string $class, string $method, array $input): mixed
    {
        try {
            return (new $class())->$method(...$input);
        } catch (\Throwable $error) {
            throw new Refusal(Contacts::hide(mb_substr(Fields::plain($error->getMessage()), 0, 300)));
        }
    }
}
