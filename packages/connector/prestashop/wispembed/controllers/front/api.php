<?php

use Wisp\Embed\API;
use Wisp\Embed\Connection;
use Wisp\Embed\Storefront;

/** The routes that the pages of the shop call, and the two that the Console reads. */
class WispembedApiModuleFrontController extends ModuleFrontController
{
    public function initContent(): void
    {
        $route = (string) Tools::getValue('route');
        $forConsole = ['Access-Control-Allow-Origin' => WISP_EMBED_CONSOLE, 'Vary' => 'Origin'];
        if ($route === '/shown') {
            $isConnected = Connection::current() !== null;
            API::answer(fn () => ['shown' => $isConnected && Connection::isShown(), 'previewed' => $isConnected && !Connection::isShown()], $forConsole);
        }
        if ($route === '/content') {
            API::answer(fn () => Storefront::content(), $forConsole);
        }
        API::answer(fn () => API::shop($route));
    }
}
