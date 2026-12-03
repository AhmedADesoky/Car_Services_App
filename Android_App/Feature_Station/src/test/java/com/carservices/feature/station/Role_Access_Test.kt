package com.carservices.feature.station

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What each default role sees in the app. Permission lists are the server's defaults
 * (Backend/src/Common/Rbac/Default_Roles.ts); the server's own matrix test is Backend/Tests/Access/Role_Matrix.spec.ts.
 */
class Role_Access_Test {
    private val all = listOf(
        "workers.create", "workers.update", "workers.deactivate", "workers.view", "workers.face.enroll", "branches.manage",
        "attendance.checkin", "attendance.view", "attendance.correct", "orders.create", "orders.view", "orders.cancel",
        "customers.view", "customers.create", "customers.delete", "catalog.manage", "tax.manage", "payments.record", "payments.view",
        "finance.correct", "reports.operations", "reports.finance", "accounting.manage", "cash.close", "data.import", "data.export",
        "roles.manage", "audit.view", "settings.manage", "support_access.grant",
    )
    private val roles = mapOf(
        "owner" to all,
        "branch_manager" to listOf("workers.view", "workers.update", "attendance.checkin", "attendance.view", "attendance.correct",
            "orders.create", "orders.view", "orders.cancel", "customers.view", "customers.create", "payments.record", "reports.operations", "cash.close"),
        "cashier" to listOf("attendance.checkin", "orders.view", "customers.view", "customers.create", "payments.record", "payments.view", "cash.close"),
        "worker" to listOf("attendance.checkin", "orders.create", "orders.view", "customers.view", "customers.create", "payments.record"),
        "accountant" to listOf("workers.view", "orders.view", "customers.view", "payments.view", "reports.finance", "accounting.manage", "cash.close",
            "data.import", "data.export", "audit.view"),
    )
    private fun access(role: String) = Access(roles.getValue(role).toSet())
    private fun menu(role: String) = Screen.entries.filter { it.inMenu && access(role).can(it) }.map { it.name }.toSet()

    @Test fun owner_sees_every_screen() {
        assertEquals(Screen.entries.filter { it.inMenu }.map { it.name }.toSet(), menu("owner"))
        assertEquals(Screen.Dashboard, access("owner").home)
    }

    @Test fun worker_sees_only_their_day_and_cars() {
        assertEquals(setOf("S2", "W7", "CheckIn", "CheckOut", "Scan", "Notifications", "Offline"), menu("worker"))
        assertEquals(null, access("worker").home)                    // shift home
        assertTrue(access("worker").can(Screen.Checkout))            // takes payment at the car
        assertFalse(access("worker").can(Screen.Finance))
    }

    @Test fun cashier_takes_money_but_cannot_open_orders() {
        assertEquals(setOf("S2", "W7", "CheckIn", "CheckOut", "Payments", "Drawer", "Notifications", "Offline"), menu("cashier"))
        assertFalse(access("cashier").can(Screen.Scan))              // no scan orb
        assertTrue(access("cashier").can(Screen.Checkout))
    }

    @Test fun branch_manager_runs_the_branch_without_money_reports() {
        assertEquals(setOf("S2", "W7", "CheckIn", "CheckOut", "Scan", "Dashboard", "Attendance", "Performance", "Drawer", "W1", "Notifications", "Offline"), menu("branch_manager"))
        assertEquals(Screen.Dashboard, access("branch_manager").home)
        assertFalse(access("branch_manager").can(Screen.Finance))
        assertFalse(access("branch_manager").can(Screen.W2))         // cannot add people
    }

    @Test fun accountant_gets_finance_home_and_exports() {
        assertEquals(setOf("S2", "W7", "Finance", "Payments", "Drawer", "W1", "Excel", "Activity", "Notifications", "Offline"), menu("accountant"))
        assertEquals(Screen.Finance, access("accountant").home)
        assertFalse(access("accountant").can(Screen.CheckIn))         // no attendance
        assertFalse(access("accountant").can(Screen.Scan))
    }

    @Test fun nothing_is_visible_without_permissions() {
        assertEquals(setOf("S2", "W7", "Notifications", "Offline"), Screen.entries.filter { it.inMenu && Access(emptySet()).can(it) }.map { it.name }.toSet())
    }
}
