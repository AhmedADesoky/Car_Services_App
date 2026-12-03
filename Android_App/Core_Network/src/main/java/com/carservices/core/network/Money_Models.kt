package com.carservices.core.network

import kotlinx.serialization.Serializable

/* Phase 7: dashboards (16, 23), performance (18), payments list (24), cash drawer (S11). Money is always in fils. */

@Serializable
data class TrendPoint(val day: String, val revenueFils: Long = 0, val receipts: Int = 0)

@Serializable
data class TopService(val serviceId: String, val nameEn: String, val nameAr: String? = null, val qty: Int = 0, val revenueFils: Long = 0)

@Serializable
data class LiveOrders(val open: Int = 0, val working: Int = 0, val ready: Int = 0)

@Serializable
data class DashAttendance(val present: Int = 0, val late: Int = 0, val team: Int = 0)

@Serializable
data class OwnerDashboard(
    val range: String, val from: String, val to: String,
    val revenueFils: Long = 0, val receipts: Int = 0, val averageTicketFils: Long = 0, val refundsFils: Long = 0,
    val previousRevenueFils: Long = 0, val changePct: Double? = null,
    val trend: List<TrendPoint> = emptyList(), val topServices: List<TopService> = emptyList(),
    val orders: LiveOrders = LiveOrders(), val attendance: DashAttendance = DashAttendance(), val averageOrderMinutes: Int? = null,
)

@Serializable
data class FinanceByMethod(val cashFils: Long = 0, val knetFils: Long = 0, val cardFils: Long = 0, val cashRefundsFils: Long = 0)

@Serializable
data class FinanceBranch(val branchId: String, val branch: String, val revenueFils: Long = 0, val receipts: Int = 0, val refundsFils: Long = 0)

@Serializable
data class FinanceMonth(val period: String, val revenueFils: Long = 0, val refundsFils: Long = 0)

@Serializable
data class DrawerSummary(val closes: Int = 0, val differenceFils: Long = 0, val shortFils: Long = 0, val overFils: Long = 0)

@Serializable
data class FinanceDashboard(
    val from: String, val to: String, val receipts: Int = 0, val grossFils: Long = 0, val taxFils: Long = 0, val netSalesFils: Long = 0,
    val refunds: Int = 0, val refundsFils: Long = 0, val netAfterRefundsFils: Long = 0, val byMethod: FinanceByMethod = FinanceByMethod(),
    val byBranch: List<FinanceBranch> = emptyList(), val byMonth: List<FinanceMonth> = emptyList(), val drawer: DrawerSummary = DrawerSummary(),
)

@Serializable
data class WorkerPerformance(
    val userId: String, val name: String, val servicesDone: Int = 0, val ordersTouched: Int = 0, val serviceRevenueFils: Long = 0,
    val workedServiceMinutes: Int = 0, val averageServiceMinutes: Int? = null, val daysPresent: Int = 0, val lateDays: Int = 0,
    val lateMinutes: Int = 0, val minutesOnSite: Int = 0,
)

@Serializable
data class PerformanceReport(val from: String, val to: String, val workers: List<WorkerPerformance> = emptyList())

@Serializable
data class Movement(
    val id: String, val kind: String, val method: String, val amountFils: Long, val at: String, val receiptId: String, val receipt: String,
    val refundNumber: String? = null, val reason: String? = null, val by: String? = null, val branch: String = "", val plateKey: String = "",
)

@Serializable
data class MovementPage(val items: List<Movement> = emptyList(), val nextCursor: String? = null)

@Serializable
data class CashDrawer(
    val status: String, val branchId: String, val date: String,
    val openingFloatFils: Long = 0, val cashSalesFils: Long = 0, val cashRefundsFils: Long = 0, val expectedFils: Long = 0,
    val knetFils: Long = 0, val cardFils: Long = 0, val receipts: Int = 0, val previousLeftFils: Long? = null,
    val countedFils: Long? = null, val differenceFils: Long? = null, val leftFils: Long? = null, val note: String? = null,
    val closedBy: String? = null, val closedAt: String? = null, val noteAboveFils: Long = 1000,
)

@Serializable
data class DrawerCloseRequest(
    val branchId: String, val countedFils: Long, val leftFils: Long? = null, val openingFloatFils: Long? = null, val note: String? = null,
)
