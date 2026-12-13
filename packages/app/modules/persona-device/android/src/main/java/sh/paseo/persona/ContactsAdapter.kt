package sh.paseo.persona

import android.Manifest
import android.content.ContentProviderOperation
import android.content.ContentUris
import android.content.Context
import android.provider.ContactsContract as C
import org.json.JSONObject

internal class ContactsAdapter(private val context: Context, private val execution: ExecutionContext) {
    companion object { val tools = listOf("contacts.search", "contacts.create", "contacts.update") }
    private val resolver = context.contentResolver
    fun execute(tool: String, args: JSONObject): Map<String, Any?> {
        if (tool == "contacts.search") {
            context.permission(Manifest.permission.READ_CONTACTS)
            val uri = android.net.Uri.withAppendedPath(C.Contacts.CONTENT_FILTER_URI, android.net.Uri.encode(args.text("query")))
            val items = mutableListOf<Map<String, Any?>>()
            resolver.query(uri, arrayOf(C.Contacts._ID, C.Contacts.DISPLAY_NAME_PRIMARY), null, null,
                C.Contacts.DISPLAY_NAME_PRIMARY + " ASC")?.use { cursor ->
                while (cursor.moveToNext() && items.size < args.limit) {
                    val id = cursor.number(C.Contacts._ID)
                    val phones = mutableListOf<Map<String, String?>>()
                    resolver.query(C.CommonDataKinds.Phone.CONTENT_URI,
                        arrayOf(C.CommonDataKinds.Phone.NUMBER, C.CommonDataKinds.Phone.LABEL),
                        C.CommonDataKinds.Phone.CONTACT_ID + "=?", arrayOf(id.toString()), null)?.use { rows ->
                        while (rows.moveToNext() && phones.size < 50) phones.add(mapOf(
                            "value" to rows.string(C.CommonDataKinds.Phone.NUMBER), "label" to rows.string(C.CommonDataKinds.Phone.LABEL)))
                    }
                    items.add(mapOf("id" to id.toString(), "name" to cursor.string(C.Contacts.DISPLAY_NAME_PRIMARY), "phones" to phones))
                }
            } ?: unavailable("Contacts provider unavailable")
            return mapOf("contacts" to items)
        }
        context.permission(Manifest.permission.WRITE_CONTACTS)
        val create = tool == "contacts.create"
        val operations = arrayListOf<ContentProviderOperation>()
        var rawId: Long? = null
        if (create) {
            operations.add(ContentProviderOperation.newInsert(C.RawContacts.CONTENT_URI)
                .withValue(C.RawContacts.ACCOUNT_TYPE, null).withValue(C.RawContacts.ACCOUNT_NAME, null).build())
        } else {
            context.permission(Manifest.permission.READ_CONTACTS)
            val rawIDs = mutableListOf<Long>()
            resolver.query(C.RawContacts.CONTENT_URI, arrayOf(C.RawContacts._ID),
                C.RawContacts.CONTACT_ID + "=? AND " + C.RawContacts.DELETED + "=0", arrayOf(args.id().toString()), null)?.use {
                while (it.moveToNext()) rawIDs.add(it.number(C.RawContacts._ID))
            } ?: unavailable("Contacts provider unavailable")
            if (rawIDs.size != 1) throw NativeFailure("ambiguous", "Select an unambiguous single-account contact; merged contacts are not changed")
            rawId = rawIDs.single()
        }
        fun insert(mime: String, fields: Map<String, Any?>) {
            val builder = ContentProviderOperation.newInsert(C.Data.CONTENT_URI).withValue(C.Data.MIMETYPE, mime)
            if (create) builder.withValueBackReference(C.Data.RAW_CONTACT_ID, 0) else builder.withValue(C.Data.RAW_CONTACT_ID, rawId)
            fields.forEach { (key, value) -> builder.withValue(key, value) }
            operations.add(builder.build())
        }
        fun existing(mime: String, fields: Array<String>): Pair<Long, Map<String, String?>>? {
            resolver.query(C.Data.CONTENT_URI, arrayOf(C.Data._ID, *fields),
                C.Data.RAW_CONTACT_ID + "=? AND " + C.Data.MIMETYPE + "=?", arrayOf(rawId.toString(), mime), null)?.use {
                if (!it.moveToFirst()) return null
                val row = Pair(it.number(C.Data._ID), fields.associateWith { name -> it.string(name) })
                if (it.moveToNext()) throw NativeFailure("ambiguous", "Contact has multiple $mime rows")
                return row
            }
            return null
        }
        if (create || args.has("givenName") || args.has("familyName")) {
            val mime = C.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE
            val keys = arrayOf(C.CommonDataKinds.StructuredName.GIVEN_NAME, C.CommonDataKinds.StructuredName.FAMILY_NAME)
            val old = if (create) null else existing(mime, keys)
            val fields = mapOf(keys[0] to if (args.has("givenName")) args.text("givenName") else old?.second?.get(keys[0]),
                keys[1] to if (args.has("familyName")) args.text("familyName") else old?.second?.get(keys[1]))
            if (old == null) insert(mime, fields) else {
                val op = ContentProviderOperation.newUpdate(ContentUris.withAppendedId(C.Data.CONTENT_URI, old.first))
                fields.forEach { (key, value) -> op.withValue(key, value) }; operations.add(op.build())
            }
        }
        if (args.has("company")) {
            val mime = C.CommonDataKinds.Organization.CONTENT_ITEM_TYPE
            val old = if (create) null else existing(mime, arrayOf(C.CommonDataKinds.Organization.COMPANY))
            if (old == null) insert(mime, mapOf(C.CommonDataKinds.Organization.COMPANY to args.text("company"))) else
                operations.add(ContentProviderOperation.newUpdate(ContentUris.withAppendedId(C.Data.CONTENT_URI, old.first))
                    .withValue(C.CommonDataKinds.Organization.COMPANY, args.text("company")).build())
        }
        for ((key, mime, valueColumn, labelColumn, typeColumn) in listOf(
            listOf("phones", C.CommonDataKinds.Phone.CONTENT_ITEM_TYPE, C.CommonDataKinds.Phone.NUMBER, C.CommonDataKinds.Phone.LABEL, C.CommonDataKinds.Phone.TYPE),
            listOf("emails", C.CommonDataKinds.Email.CONTENT_ITEM_TYPE, C.CommonDataKinds.Email.ADDRESS, C.CommonDataKinds.Email.LABEL, C.CommonDataKinds.Email.TYPE))) {
            if (!args.has(key)) continue
            if (!create && args.optBoolean("replace", false)) operations.add(ContentProviderOperation.newDelete(C.Data.CONTENT_URI)
                .withSelection(C.Data.RAW_CONTACT_ID + "=? AND " + C.Data.MIMETYPE + "=?", arrayOf(rawId.toString(), mime)).build())
            val values = args.getJSONArray(key)
            for (i in 0 until values.length().coerceAtMost(50)) {
                val value = values.getJSONObject(i)
                insert(mime, mapOf(valueColumn to value.text("value"), labelColumn to value.optString("label", "Paseo"), typeColumn to 0))
            }
        }
        if (operations.isEmpty()) return mapOf("id" to args.text("id"), "changed" to false)
        execution.check()
        val results = resolver.applyBatch(C.AUTHORITY, operations)
        if (create) {
            val rawUri = results.firstOrNull()?.uri
            return committedContactResult(rawUri?.toString()) {
                val id = rawUri?.let(ContentUris::parseId) ?: unavailable("Provider returned no raw contact ID")
                val aggregateId = resolver.query(ContentUris.withAppendedId(C.RawContacts.CONTENT_URI, id),
                    arrayOf(C.RawContacts.CONTACT_ID), null, null, null)?.use {
                    if (it.moveToFirst()) it.number(C.RawContacts.CONTACT_ID).toString() else null
                } ?: unavailable("Aggregate ID unavailable")
                mapOf("id" to aggregateId, "rawContactId" to id.toString())
            }
        }
        return mapOf("id" to args.text("id"), "changed" to true)
    }
}
