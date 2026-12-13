// Adapted from Persona ContactsTool.swift (MIT).
import Contacts
import Foundation

@MainActor final class ContactsAdapter {
    static let tools = ["contacts.search", "contacts.create", "contacts.update"]
    private let store = CNContactStore()
    private let keys: [CNKeyDescriptor] = [CNContactIdentifierKey, CNContactGivenNameKey, CNContactFamilyNameKey, CNContactOrganizationNameKey, CNContactPhoneNumbersKey, CNContactEmailAddressesKey].map { $0 as CNKeyDescriptor }
    private func authorize() async throws {
        if CNContactStore.authorizationStatus(for: .contacts) == .notDetermined {
            try requireUsage("NSContactsUsageDescription")
            guard try await store.requestAccess(for: .contacts) else { throw denied("Contacts access denied") }
        }
        let status = CNContactStore.authorizationStatus(for: .contacts)
        // Limited access must remain limited; fetching a hidden identifier still fails.
        guard status != .denied && status != .restricted else { throw denied("Contacts access denied") }
    }
    func execute(_ tool: String, _ a: Arguments) async throws -> Any {
        try await authorize()
        if tool == "contacts.search" {
            let query = try a.string("query").lowercased()
            let phoneQuery = query.filter { $0.isNumber }
            var matches: [[String: Any]] = []
            let request = CNContactFetchRequest(keysToFetch: keys)
            request.sortOrder = .userDefault
            try store.enumerateContacts(with: request) { c, stop in
                let fields = [c.givenName, c.familyName, "\(c.givenName) \(c.familyName)", c.organizationName] + c.emailAddresses.map { String($0.value) } + c.phoneNumbers.map { $0.value.stringValue }
                if fields.contains(where: { $0.lowercased().contains(query) }) ||
                    (!phoneQuery.isEmpty && c.phoneNumbers.contains(where: { $0.value.stringValue.filter { $0.isNumber }.contains(phoneQuery) })) {
                    matches.append(self.json(c))
                    if matches.count >= a.limit { stop.pointee = true }
                }
            }
            return ["contacts": matches]
        }
        let c: CNMutableContact
        if tool == "contacts.update" { c = try store.unifiedContact(withIdentifier: a.string("id"), keysToFetch: keys).mutableCopy() as! CNMutableContact }
        else { c = CNMutableContact() }
        if let v = a.values["givenName"] as? String { c.givenName = v }
        if let v = a.values["familyName"] as? String { c.familyName = v }
        if let v = a.values["company"] as? String { c.organizationName = v }
        let replace = tool == "contacts.create" || a.bool("replace")
        if let phones = a.values["phones"] as? [[String: String]] {
            let values = try phones.map { p -> CNLabeledValue<CNPhoneNumber> in
                guard let value = p["value"] else { throw NativeFailure("invalid_request", "Phone value missing") }
                return CNLabeledValue(label: p["label"], value: CNPhoneNumber(stringValue: value))
            }
            c.phoneNumbers = replace ? values : c.phoneNumbers + values
        }
        if let emails = a.values["emails"] as? [[String: String]] {
            let values = try emails.map { p -> CNLabeledValue<NSString> in
                guard let value = p["value"] else { throw NativeFailure("invalid_request", "Email value missing") }
                return CNLabeledValue(label: p["label"], value: value as NSString)
            }
            c.emailAddresses = replace ? values : c.emailAddresses + values
        }
        let save = CNSaveRequest()
        if tool == "contacts.create" { save.add(c, toContainerWithIdentifier: nil) } else { save.update(c) }
        try a.context.check()
        try store.execute(save)
        return json(c)
    }
    private func json(_ c: CNContact) -> [String: Any] {
        ["id": c.identifier, "givenName": c.givenName, "familyName": c.familyName, "company": c.organizationName,
         "phones": c.phoneNumbers.map { ["value": $0.value.stringValue, "label": $0.label ?? "other"] },
         "emails": c.emailAddresses.map { ["value": String($0.value), "label": $0.label ?? "other"] }]
    }
}
