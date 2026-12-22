import XCTest
@testable import Warshtek

/// Every fixture is shaped like a real backend answer. Missing optional keys must fall back to the same defaults as Android.
final class Model_Decoding_Tests: XCTestCase {

    func testAuthModels() throws {
        let signed = try Fixture.decode(LoginResponse.self, "login_signed_in")
        XCTAssertEqual(signed.accessToken, "a1")
        XCTAssertFalse(signed.mfaRequired)
        XCTAssertEqual(signed.user.permissions.count, 3)

        let mfa = try Fixture.decode(LoginResponse.self, "login_mfa_email")
        XCTAssertTrue(mfa.mfaRequired)
        XCTAssertEqual(mfa.mfaMethod, "email")
        XCTAssertEqual(mfa.code?.resendInSeconds, 60)

        let setup = try Fixture.decode(LoginResponse.self, "login_setup")
        XCTAssertEqual(setup.setup?.password, true)
        XCTAssertEqual(setup.setup?.emailHint, "ow***@gmail.com")

        let me = try Fixture.decode(MeResponse.self, "me")
        XCTAssertEqual(me.locale, "ar")
        let bind = try Fixture.decode(BindResponse.self, "bind")
        XCTAssertEqual(bind.stationCode, "DEMO01")
    }

    func testOrderModels() throws {
        let list = try Fixture.decode(OrderList.self, "order_list")
        XCTAssertEqual(list.items.first?.vehicle.plateKey, "12-34567")
        XCTAssertEqual(list.counts["in_progress"], 1)
        XCTAssertEqual(list.items.first?.waitingSeconds, 0, "missing key falls back to 0")

        let order = try Fixture.decode(OrderDetail.self, "order_detail")
        XCTAssertEqual(order.version, 3)
        XCTAssertEqual(order.items.first?.running, true)
        XCTAssertEqual(order.items.first?.paused, false)
        XCTAssertFalse(order.canMarkReady)

        let receipt = try Fixture.decode(Receipt.self, "receipt")
        XCTAssertEqual(receipt.changeFils, 5000)
        XCTAssertEqual(receipt.whatsappStatus, "none")
        XCTAssertTrue(receipt.permissions.refund)
    }

    func testCarModels() throws {
        let scan = try Fixture.decode(PlateScanResult.self, "plate_scan_result")
        XCTAssertEqual(scan.vehicle?.plateType, "private")
        let v = try Fixture.decode(Vehicle.self, "vehicle")
        XCTAssertEqual(v.year, 2022)
        let c = try Fixture.decode(CustomerDetail.self, "customer")
        XCTAssertEqual(c.vehicles.count, 1)
        XCTAssertFalse(c.whatsappOptIn)
        let s = try Fixture.decode(ServiceItem.self, "service_item")
        XCTAssertEqual(s.taxCode, "standard")
        XCTAssertFalse(s.retired)
    }

    func testAttendanceModels() throws {
        let me = try Fixture.decode(AttendanceMe.self, "attendance_me")
        XCTAssertTrue(me.checkedIn)
        XCTAssertEqual(me.open?.lateMinutes, 2)
        XCTAssertFalse(me.faceReenrolRequired)

        let refused = try Fixture.decode(CheckResult.self, "check_result_refused")
        XCTAssertEqual(refused.reason, "OUTSIDE_GEOFENCE")
        XCTAssertEqual(refused.checks?.location?.distanceM, 412)
        XCTAssertEqual(refused.models?.livenessApproved, false)

        let board = try Fixture.decode(AttendanceBoard.self, "attendance_board")
        XCTAssertEqual(board.totals.inside, 3)
        XCTAssertEqual(board.workers.first?.records.first?.lateMinutes, 12)
    }

    func testMoneyModels() throws {
        let d = try Fixture.decode(OwnerDashboard.self, "owner_dashboard")
        XCTAssertEqual(d.revenueFils, 245_500)
        XCTAssertEqual(d.trend.count, 2)
        XCTAssertEqual(d.refundsFils, 0)
        let f = try Fixture.decode(FinanceDashboard.self, "finance_dashboard")
        XCTAssertEqual(f.byMethod.knetFils, 1_100_000)
        XCTAssertTrue(f.byMonth.isEmpty)
        let drawer = try Fixture.decode(CashDrawer.self, "cash_drawer_open")
        XCTAssertEqual(drawer.previousLeftFils, 20000)
        XCTAssertNil(drawer.countedFils)
        let page = try Fixture.decode(MovementPage.self, "movement_page")
        XCTAssertEqual(page.items.first?.branch, "")
        let perf = try Fixture.decode(PerformanceReport.self, "performance")
        XCTAssertEqual(perf.workers.first?.minutesOnSite, 0)
    }

    func testStationModels() throws {
        let setup = try Fixture.decode(SetupState.self, "setup_state")
        XCTAssertEqual(setup.nextStep, "tax")
        XCTAssertEqual(setup.station.currency, "KWD")
        XCTAssertEqual(setup.station.timeZone, "Asia/Kuwait")
        let branches = try Fixture.decode(BranchList.self, "branch_list")
        XCTAssertEqual(branches.items.first?.geofence?.radiusM, 120)
        XCTAssertEqual(branches.usage.limit, 3)
        let workers = try Fixture.decode(WorkerPage.self, "worker_page")
        XCTAssertEqual(workers.seats.used, 5)
        let w = try Fixture.decode(WorkerDetail.self, "worker_detail")
        XCTAssertEqual(w.version, 7)
        XCTAssertEqual(w.employmentType, "full_time")
        XCTAssertEqual(w.assignedHoursPerDay, 8)
        let created = try Fixture.decode(WorkerCreated.self, "worker_created")
        XCTAssertEqual(created.invitation.sentBy, "sms")
        XCTAssertEqual(created.invitation.purpose, "activate", "missing purpose falls back to activate")
    }

    func testSystemModels() throws {
        let rates = try Fixture.decode([TaxRate].self, "tax_rates")
        XCTAssertEqual(rates.last?.ratePct, 5)
        let roles = try Fixture.decode([StationRole].self, "roles")
        XCTAssertTrue(roles[0].isSystem)
        let n = try Fixture.decode(NotificationPage.self, "notifications")
        XCTAssertEqual(n.items.first?.data["orderId"], "o-1")
        let st = try Fixture.decode(StationSettings.self, "station_settings")
        XCTAssertFalse(st.notify.drawerReminder)
        let plan = try Fixture.decode(StationPlan.self, "station_plan")
        XCTAssertNil(plan.usage.plateScansThisMonth.limit)
        let support = try Fixture.decode(SupportAccess.self, "support_access")
        XCTAssertNotNil(support.active)
        let audit = try Fixture.decode(AuditPage.self, "audit_page")
        XCTAssertEqual(audit.nextBeforeSeq, 41)
        XCTAssertEqual(audit.items.first?.text?.title.en, "Refunded 5.000 KWD on receipt R-1042")
        XCTAssertEqual(audit.items.first?.text?.lines.first?.label.ar, "السبب")
    }

    func testAiModels() throws {
        let ai = try Fixture.decode(StationAi.self, "station_ai")
        XCTAssertEqual(ai.samples.needed, 300)
        XCTAssertEqual(ai.models.first?.metrics.stationTest?.newExact, 0.95)
        XCTAssertNil(ai.openJob)
        let consent = try Fixture.decode(AiConsent.self, "ai_consent")
        XCTAssertTrue(consent.plateTraining)
        XCTAssertNil(consent.donationSetAt)
        let face = try Fixture.decode(FaceDataConsent.self, "face_data_consent")
        XCTAssertTrue(face.stationDonates)
    }

    func testProblems() throws {
        let p = try Fixture.decode(Problem.self, "problem_version_conflict")
        XCTAssertEqual(p.code, "VERSION_CONFLICT")
        XCTAssertEqual(p.status, 409)
        let limit = try Fixture.decode(Problem.self, "problem_plan_limit")
        XCTAssertEqual(limit.firstError("resource"), "workers")
    }

    func testEmptyObjectsUseDefaults() throws {
        let d = Data("{}".utf8)
        XCTAssertEqual(try Api_Client.decoder.decode(AiConsent.self, from: d).textVersion, "plate-training-v1")
        XCTAssertEqual(try Api_Client.decoder.decode(StationSettings.self, from: d).knet.mode, "manual_reference")
        XCTAssertEqual(try Api_Client.decoder.decode(FaceDataConsent.self, from: d).textVersion, "face-data-v1")
        XCTAssertEqual(try Api_Client.decoder.decode(UnreadCount.self, from: d).unread, 0)
    }

    func testRequestsEncodeLikeAndroid() throws {
        let meta = CheckMeta(challengeId: "c-1", nonce: "n", location: CheckLocation(lat: 29.3, lng: 47.9, accuracyM: 8, mock: false))
        let json = try JSONSerialization.jsonObject(with: Api_Client.encoder.encode(meta)) as? [String: Any]
        XCTAssertEqual(json?["challengeId"] as? String, "c-1")
        XCTAssertNil(json?["integrity"], "nil optionals are left out, like explicitNulls = false")
        XCTAssertEqual(FaceConsent.currentTextVersion, "face-consent-2026-11")
    }

    /* --------------------------------------------- subscription, billing, reports, car times, account links */

    func testSubscriptionInMe() throws {
        let me = try Fixture.decode(MeResponse.self, "me_trial")
        XCTAssertEqual(me.subscription?.plan.code, "pro")
        XCTAssertEqual(me.subscription?.trial?.phase, "active")
        XCTAssertEqual(me.subscription?.trial?.daysLeft, 2)
        XCTAssertNil(me.subscription?.paid)
        XCTAssertTrue(me.mfaEnabled)
        XCTAssertEqual(me.mfaMethod, "email")
        let old = try Fixture.decode(MeResponse.self, "me")
        XCTAssertNil(old.subscription, "an older server without subscription still decodes")
        XCTAssertFalse(old.mfaEnabled)
    }

    func testBillingModels() throws {
        let o = try Fixture.decode(BillingOverview.self, "billing_overview")
        XCTAssertEqual(o.current.planCode, "free")
        XCTAssertEqual(o.current.trial?.phase, "ended")
        XCTAssertEqual(o.plans.count, 2)
        XCTAssertEqual(o.plans[1].priceMonthlyFils, 35000)
        XCTAssertTrue(o.plans[1].allows("fine_tune"))
        XCTAssertFalse(o.plans[0].allows("fine_tune"))
        XCTAssertEqual(o.features.first?.needsLimit, "fine_tune")
        XCTAssertEqual(o.features.first?.descriptionEn, "", "missing description falls back to empty")
        XCTAssertEqual(o.openInvoices.first?.lines.count, 2)
        XCTAssertEqual(o.openInvoices.first?.currency, "KWD")
        XCTAssertTrue(o.payment.practice)
        XCTAssertEqual(o.currency, "KWD")

        let list = try Fixture.decode(InvoiceList.self, "invoice_list")
        XCTAssertEqual(list.items.first?.status, "paid")
        XCTAssertEqual(list.items.first?.payments.first?.method, "knet")
        XCTAssertNil(list.items.first?.payments.first?.last4, "no card digits for KNET")

        let pay = try Fixture.decode(CheckoutPlanResult.self, "checkout_plan_result")
        XCTAssertFalse(pay.switched)
        XCTAssertEqual(pay.amountFils, 45000)
        XCTAssertNotNil(pay.paymentUrl)
    }

    func testCarTimesAndStay() throws {
        let o = try Fixture.decode(OrderDetail.self, "order_car_out")
        XCTAssertEqual(o.stationSeconds, 9000)
        XCTAssertEqual(o.repairSeconds, 5400)
        XCTAssertEqual(o.stay?.amountFils, 1000)
        XCTAssertEqual(o.items.last?.kind, "stay_time")
        XCTAssertEqual(o.items.first?.kind, "service", "missing kind falls back to service")
        let plain = try Fixture.decode(OrderDetail.self, "order_detail")
        XCTAssertNil(plain.carInAt)
        XCTAssertNil(plain.stay)

        let st = try Fixture.decode(StationSettings.self, "station_settings_stay")
        XCTAssertEqual(st.stayPricing, StayPricing(enabled: true, hourlyFils: 500, freeMinutes: 60))
        let old = try Fixture.decode(StationSettings.self, "station_settings")
        XCTAssertFalse(old.stayPricing.enabled)
        XCTAssertEqual(old.stayPricing.freeMinutes, 60)
    }

    func testAccountLinkRequestsNeverCarryPasswords() throws {
        let body = WorkerCreateRequest(fullNameEn: "Ali", phone: "+96551234567", branchIds: ["b-1"], primaryBranchId: "b-1", email: "ali@example.com", inviteBy: "email")
        let json = try XCTUnwrap(jsonObject(try Api_Client.encoder.encode(body)))
        XCTAssertEqual(json["inviteBy"] as? String, "email")
        XCTAssertNil(json["password"])
        let forgot = try XCTUnwrap(jsonObject(try Api_Client.encoder.encode(ForgotPasswordRequest(stationCode: "DEMO01", deviceId: "d-1", username: "ali", channel: "email"))))
        XCTAssertEqual(forgot["channel"] as? String, "email")
    }

    @MainActor
    func testBannerState() {
        XCTAssertNil(Banner_State.from(nil))
        let trial = Subscription(plan: SubscriptionPlan(code: "pro", name: "Pro"), trial: SubscriptionPeriod(phase: "active", daysLeft: 10))
        XCTAssertEqual(Banner_State.from(trial)?.urgent, false)
        let last = Subscription(plan: SubscriptionPlan(code: "pro", name: "Pro"), trial: SubscriptionPeriod(phase: "active", daysLeft: 2))
        XCTAssertEqual(Banner_State.from(last)?.urgent, true)
        let grace = Subscription(plan: SubscriptionPlan(code: "pro", name: "Pro"), trial: SubscriptionPeriod(phase: "grace", daysLeft: 0))
        XCTAssertEqual(Banner_State.from(grace)?.urgent, true)
        let paidOk = Subscription(plan: SubscriptionPlan(code: "pro", name: "Pro"), paid: SubscriptionPeriod(phase: "active", daysLeft: 20))
        XCTAssertNil(Banner_State.from(paidOk), "nothing to show while the paid month is running")
        let due = Subscription(plan: SubscriptionPlan(code: "pro", name: "Pro"), paid: SubscriptionPeriod(phase: "due", daysLeft: 5))
        XCTAssertEqual(Banner_State.from(due)?.urgent, false)
    }
}
