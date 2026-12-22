import SwiftUI

/* ===================================================================== 02 worker home */

struct Worker_Home_Screen: View {
    @Environment(App_State.self) private var app
    @Environment(Station_Nav.self) private var nav
    @Environment(\.access) private var access
    let userName: String
    let stationName: String
    @State private var board: Orders_View_Model?
    @State private var me: AttendanceMe?
    @State private var unread = 0

    private var greeting: String {
        let hour = Calendar.current.component(.hour, from: Date())
        if hour < 12 { return l("Good morning", "صباح الخير") }
        if hour < 18 { return l("Good afternoon", "مساء الخير") }
        return l("Good evening", "مساء النور")
    }

    var body: some View {
        let counts = board?.counts ?? [:]
        let first = userName.split(separator: " ").first.map(String.init) ?? ""
        Car_Page(title: [greeting, first].filter { !$0.isEmpty }.joined(separator: ", "),
                 subtitle: stationName.isEmpty ? l("Your station", "محطتك") : stationName,
                 actions: [Page_Action(systemImage: unread > 0 ? "bell.badge" : "bell", label: l("Notifications", "الإشعارات")) { nav.open(.notifications) }]) {
            Subscription_Banner()
            // face check-in is a subscription feature (the server drops attendance permissions without it)
            if access.can("attendance.checkin") {
                Shift_Card(me: me) { nav.open(me?.checkedIn == true ? .checkOut : .checkIn) }
            }
            HStack(spacing: 12) {
                Stat_Tile(label: l("Active orders", "طلبات نشطة"), value: "\((counts["open"] ?? 0) + (counts["in_progress"] ?? 0) + (counts["ready"] ?? 0))", systemImage: "timer")
                Stat_Tile(label: l("In progress", "قيد التنفيذ"), value: "\(counts["in_progress"] ?? 0)", systemImage: "checkmark.circle")
                Stat_Tile(label: l("To pay", "للدفع"), value: "\(counts["ready"] ?? 0)", systemImage: "car", tint: Car_Colors.orange)
            }
            if access.can("orders.view") { Home_Orders() }
        }
        .task {
            if access.can("attendance.checkin") { me = await apiCall { try await app.api.attendanceMe() }.value }
            unread = await apiCall { try await app.api.unreadCount() }.value?.unread ?? 0
        }
        .task {
            if board == nil { board = Orders_View_Model(api: app.api) }
            if access.can("orders.view") { await board?.run() }
        }
    }
}

/// The worker's shift card: status, today's shift, one clear action.
struct Shift_Card: View {
    let me: AttendanceMe?
    let onTap: () -> Void

    var body: some View {
        let open = me?.open
        let checkedIn = me?.checkedIn == true
        Button(action: onTap) {
            VStack(alignment: .leading, spacing: 0) {
                LinearGradient(colors: [Car_Colors.teal, Car_Colors.tealGlow, Car_Colors.amber], startPoint: .leading, endPoint: .trailing).frame(height: 3)
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 8) {
                                Circle().fill(checkedIn ? Car_Colors.teal : Car_Colors.amber).frame(width: 8, height: 8)
                                Text(checkedIn ? l("On shift", "في الوردية") : tr("not_checked_in"))
                                    .font(Car_Font.label).foregroundStyle(checkedIn ? Car_Colors.teal : Color(hex: 0xB7791F))
                            }
                            Text(checkedIn ? "\(l("Since", "منذ")) \(Date_Format.hhmm(open?.checkInAt))" : l("Today's shift", "وردية اليوم"))
                                .font(Car_Font.title).foregroundStyle(Car_Colors.navy)
                            if let s = open?.scheduledStart ?? me?.recent.first?.scheduledStart, let e = open?.scheduledEnd ?? me?.recent.first?.scheduledEnd {
                                Status_Pill(text: "\(Date_Format.hhmm(s)) – \(Date_Format.hhmm(e))", color: Car_Colors.teal)
                            } else if let branch = me?.branches.first?.name {
                                Status_Pill(text: branch, color: Car_Colors.teal)
                            }
                        }
                        Spacer()
                        Image(systemName: "faceid").font(.system(size: 26)).foregroundStyle(Car_Colors.navy)
                            .frame(width: 58, height: 58)
                            .background(RadialGradient(colors: [Car_Colors.tealLight, .white], center: .center, startRadius: 2, endRadius: 30), in: Circle())
                            .overlay(Circle().stroke(Car_Colors.navy.opacity(0.07), lineWidth: 1))
                    }
                    if me?.faceReenrolRequired == true {
                        Info_Note(text: Ui_Error_Text.text(code: "FACE_REENROL_REQUIRED", detail: nil, arabic: Language_State.shared.isArabic), color: Car_Colors.orange)
                    }
                    Text(checkedIn ? l("Check out with my face", "سجّل الانصراف بوجهك") : l("Check in with my face", "سجّل الحضور بوجهك"))
                        .font(Car_Font.bodyBold).foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Car_Colors.teal, in: RoundedRectangle(cornerRadius: Car_Shape.button, style: .continuous))
                }
                .padding(18)
            }
            .background(Car_Colors.surface)
            .clipShape(RoundedRectangle(cornerRadius: Car_Shape.card, style: .continuous))
            .shadow(color: Car_Colors.navy.opacity(0.06), radius: 12, y: 4)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("shift_card")
    }
}
