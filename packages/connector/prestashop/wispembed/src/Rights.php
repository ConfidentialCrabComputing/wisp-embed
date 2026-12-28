<?php

namespace Wisp\Embed;

use Access;
use Context;
use Employee;
use Validate;

/** The rights of the signed-in employee, as the owner of the shop set them for each screen of the back office. */
final class Rights
{
    private const SEE = 'AdminWispEmbed';

    private static function has(int $profileID, string $screen, string $right): bool
    {
        return $profileID > 0 && Access::isGranted('ROLE_MOD_TAB_' . strtoupper($screen) . "_$right", $profileID);
    }

    /** right is READ, CREATE, UPDATE or DELETE. */
    public static function may(string $screen, string $right): bool
    {
        return self::has((int) (Context::getContext()->employee->id_profile ?? 0), $screen, $right);
    }

    public static function maySee(int $profileID): bool
    {
        return self::has($profileID, self::SEE, 'READ');
    }

    /** Whether an employee, known by a browser and not by a session, is still one who may do this. */
    public static function isStill(int $employeeID, string $right): bool
    {
        $employee = new Employee($employeeID);
        return $employeeID > 0 && Validate::isLoadedObject($employee) && $employee->active && self::has((int) $employee->id_profile, self::SEE, $right);
    }

    /** Connecting, disconnecting and choosing the actions are for the owner. */
    public static function isOwner(): bool
    {
        return self::may(self::SEE, 'DELETE');
    }
}
