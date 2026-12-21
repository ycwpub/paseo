package sh.paseo.persona

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.BasalMetabolicRateRecord
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.Device
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.health.connect.client.units.Energy
import androidx.health.connect.client.units.Length
import androidx.health.connect.client.units.Mass
import org.json.JSONObject
import java.time.Duration
import java.time.Instant
import java.time.LocalDateTime
import java.time.Period
import java.time.ZoneId
import java.util.Base64
import kotlin.reflect.KClass

/**
 * Health Connect adapter for the shared `health.*` tool contract. It advertises no tools and every
 * call returns an explicit unsupported/unavailable envelope when Health Connect is missing or out of
 * date on the phone; nothing here fabricates health data or a granted permission. Reads are per-type
 * through Health Connect's own permission controller, the summary aggregates per local day, and the
 * single approved write submits one bounded sample and reports the id Health Connect assigned.
 */
internal class HealthConnectAdapter(private val context: Context) {
    companion object {
        const val PROVIDER = "com.google.android.apps.healthdata"

        /** The read types this build exposes; the names are the shared contract's metric names. */
        private val readMetrics = listOf(
            Metric("steps", "quantity", StepsRecord::class, "count"),
            Metric("distance", "quantity", DistanceRecord::class, "m"),
            Metric("active_energy", "quantity", ActiveCaloriesBurnedRecord::class, "kcal"),
            Metric("heart_rate", "series", HeartRateRecord::class, "count/min"),
            Metric("resting_heart_rate", "quantity", RestingHeartRateRecord::class, "count/min"),
            Metric("sleep", "category", SleepSessionRecord::class),
            Metric("weight", "quantity", WeightRecord::class, "kg"),
            Metric("resting_energy", "quantity", BasalMetabolicRateRecord::class, "kcal/day"),
        )

        /** The metrics `health.write_sample` accepts, each mapped to the record it writes. */
        private val writeMetrics = mapOf(
            "steps" to StepsRecord::class,
            "distance" to DistanceRecord::class,
            "active_energy" to ActiveCaloriesBurnedRecord::class,
            "weight" to WeightRecord::class,
            "sleep" to SleepSessionRecord::class,
        )

        private val aliases = mapOf(
            "step_count" to "steps", "body_mass" to "weight", "sleep_analysis" to "sleep",
            "active_energy_burned" to "active_energy", "basal_energy_burned" to "resting_energy",
        )

        private val asleepStages = setOf(
            SleepSessionRecord.STAGE_TYPE_SLEEPING,
            SleepSessionRecord.STAGE_TYPE_LIGHT,
            SleepSessionRecord.STAGE_TYPE_DEEP,
            SleepSessionRecord.STAGE_TYPE_REM,
        )

        val tools = listOf(
            "health.types", "health.request_access", "health.samples", "health.sources",
            "health.summary", "health.write_sample",
        )
    }

    private class Metric(
        val name: String,
        val kind: String,
        val record: KClass<out Record>,
        val unit: String? = null,
    ) {
        @Suppress("UNCHECKED_CAST")
        val readable: KClass<Record> get() = record as KClass<Record>
        val readPermission: String get() = HealthPermission.getReadPermission(record)
        val writePermission: String get() = HealthPermission.getWritePermission(record)
    }

    fun available(): Boolean = status() == HealthConnectClient.SDK_AVAILABLE
    fun status(): Int = runCatching { HealthConnectClient.getSdkStatus(context) }
        .getOrDefault(HealthConnectClient.SDK_UNAVAILABLE)

    suspend fun execute(tool: String, args: JSONObject, execution: ExecutionContext, foreground: Boolean): Map<String, Any?> {
        if (!available())
            unsupported("Health Connect is not available on this Android phone, so there is no health data to read or write.")
        execution.check()
        return when (tool) {
            "health.types" -> types(args)
            "health.request_access" -> requestAccess(args, foreground)
            "health.samples" -> samples(args, execution)
            "health.sources" -> sources(args, execution)
            "health.summary" -> summary(args, execution)
            "health.write_sample" -> writeSample(args, execution)
            else -> unsupported("$tool is unavailable on Android")
        }
    }

    private fun metric(raw: String): Metric {
        val name = aliases[raw] ?: raw
        return readMetrics.firstOrNull { it.name == name }
            ?: invalid("unknown health type \"$raw\"; call health.types for the names")
    }

    private fun metricNames(args: JSONObject): List<Metric> {
        val array = args.optJSONArray("types") ?: invalid("types is required")
        val names = (0 until array.length()).map { array.optString(it) }.filter { it.isNotBlank() }
        if (names.isEmpty() || names.size > 20) invalid("types must contain 1 through 20 health type names")
        val out = mutableListOf<Metric>()
        for (name in names) {
            val value = metric(name)
            if (value !in out) out += value
        }
        return out
    }

    private suspend fun granted(): Set<String> =
        runCatching { HealthConnectClient.getOrCreate(context).permissionController.getGrantedPermissions() }
            .getOrDefault(emptySet())

    private fun declared(): Set<String> = runCatching {
        @Suppress("DEPRECATION")
        context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
            .requestedPermissions?.toSet()
    }.getOrNull().orEmpty()

    private fun access(metric: Metric, granted: Set<String>, declared: Set<String>): String = when {
        metric.readPermission in granted -> "granted"
        metric.readPermission !in declared -> "unavailable"
        else -> "not_granted"
    }

    private fun typeRow(metric: Metric, granted: Set<String>, declared: Set<String>): Map<String, Any?> {
        val access = access(metric, granted, declared)
        val row = linkedMapOf<String, Any?>(
            "name" to metric.name,
            "identifier" to (metric.record.simpleName ?: metric.name),
            "kind" to metric.kind,
            "access" to access,
            "supported" to (access != "unavailable"),
        )
        metric.unit?.let { row["unit"] = it }
        if (access == "unavailable")
            row["reason"] = "This build of Paseo does not declare the Health Connect permission for this type."
        return row
    }

    private suspend fun types(args: JSONObject): Map<String, Any?> {
        val kind = args.optString("kind", "").takeIf { it.isNotBlank() }
        if (kind != null && kind !in listOf("quantity", "category", "workout", "activity_summary"))
            invalid("Unknown health kind")
        val granted = granted()
        val declared = declared()
        val rows = readMetrics.filter { kind == null || it.kind == kind }
            .map { typeRow(it, granted, declared) }
        return mapOf(
            "types" to rows,
            "count" to rows.size,
            "source" to "Health Connect",
            "readAuthorization" to "granted_or_not_granted_per_type",
        )
    }

    private suspend fun requestAccess(args: JSONObject, foreground: Boolean): Map<String, Any?> {
        val wanted = metricNames(args)
        if (!foreground)
            return mapOf(
                "status" to "needs_foreground",
                "note" to "Open Paseo on this device first, then call health.request_access again.",
            )
        val granted = granted()
        val declared = declared()
        val missing = wanted.filter { access(it, granted, declared) == "not_granted" }
        var opened = false
        if (missing.isNotEmpty()) {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                Intent("android.health.connect.action.MANAGE_HEALTH_PERMISSIONS")
                    .putExtra(Intent.EXTRA_PACKAGE_NAME, context.packageName)
            } else {
                Intent(HealthConnectClient.ACTION_HEALTH_CONNECT_SETTINGS)
            }
            opened = runCatching { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
        }
        return mapOf(
            "asked" to opened,
            "types" to wanted.map { typeRow(it, granted, declared) },
            "note" to when {
                opened -> "Health Connect's permission page for Paseo is open; the access above is from before the user chose."
                missing.isEmpty() -> "Nothing to ask: every type here is granted or not declared by this build."
                else -> "Health Connect's permission page could not be opened on this phone."
            },
        )
    }

    private suspend fun samples(args: JSONObject, execution: ExecutionContext): Map<String, Any?> {
        val metric = metric(args.text("type"))
        val start = Instant.ofEpochMilli(args.getLong("start"))
        val end = Instant.ofEpochMilli(args.getLong("end"))
        if (!end.isAfter(start)) invalid("end must be after start")
        val limit = args.optInt("limit", 50).coerceIn(1, 200)
        val anchor = args.optString("anchor", "").takeIf { it.isNotBlank() }
            ?.let { unb64(it) ?: invalid("anchor is not one this phone returned; leave it out to start from the beginning") }
        val requestedUnit = args.optString("unit", "").takeIf { it.isNotBlank() }
        if (requestedUnit != null && requestedUnit != metric.unit)
            invalid("unit must match the type's native unit: ${metric.unit ?: "(none)"}")
        val granted = granted()
        val declared = declared()
        val status = access(metric, granted, declared)
        if (status != "granted") {
            return mapOf(
                "type" to metric.name, "identifier" to (metric.record.simpleName ?: metric.name),
                "kind" to metric.kind, "access" to status, "samples" to emptyList<Any>(),
                "pageMayHaveMore" to false, "anchor" to null,
                "note" to if (status == "unavailable")
                    "This build of Paseo does not declare this type's Health Connect permission."
                else "Paseo may not read this type yet: call health.request_access with it while Paseo is open.",
            )
        }
        execution.check()
        val client = HealthConnectClient.getOrCreate(context)
        val response = client.readRecords(
            ReadRecordsRequest(
                metric.readable,
                TimeRangeFilter.between(start, end),
                ascendingOrder = true,
                pageSize = limit,
                pageToken = anchor,
            ),
        )
        val pageToken = response.pageToken
        return mapOf(
            "type" to metric.name, "identifier" to (metric.record.simpleName ?: metric.name),
            "kind" to metric.kind, "start" to start.toEpochMilli(), "end" to end.toEpochMilli(),
            "access" to "granted", "samples" to response.records.map { recordJson(it, metric) },
            "pageMayHaveMore" to (pageToken != null), "anchor" to pageToken?.let(::b64),
            "deleted" to emptyList<Any>(), "source" to "live",
        )
    }

    private suspend fun sources(args: JSONObject, execution: ExecutionContext): Map<String, Any?> {
        val metric = metric(args.text("type"))
        val start = Instant.ofEpochMilli(args.getLong("start"))
        val end = Instant.ofEpochMilli(args.getLong("end"))
        if (!end.isAfter(start)) invalid("end must be after start")
        val granted = granted()
        val declared = declared()
        val status = access(metric, granted, declared)
        if (status != "granted")
            return mapOf("type" to metric.name, "access" to status, "sources" to emptyList<Any>(), "devices" to emptyList<Any>())
        execution.check()
        val client = HealthConnectClient.getOrCreate(context)
        val records = client.readRecords(
            ReadRecordsRequest(metric.readable, TimeRangeFilter.between(start, end), ascendingOrder = false, pageSize = 1000),
        ).records
        val byPackage = linkedMapOf<String, Map<String, Any?>>()
        val devices = linkedMapOf<String, Map<String, Any?>>()
        for (record in records) {
            val pkg = record.metadata.dataOrigin.packageName
            byPackage.putIfAbsent(pkg, sourceJson(pkg))
            record.metadata.device?.let { devices[it.toString()] = deviceJson(it) }
        }
        return mapOf(
            "type" to metric.name,
            "sources" to byPackage.values.toList(),
            "devices" to devices.values.toList(),
            "devicesSampleLimit" to 1000,
            "deviceDiscoveryComplete" to (records.size < 1000),
            "access" to "granted",
            "source" to "live",
        )
    }

    private suspend fun summary(args: JSONObject, execution: ExecutionContext): Map<String, Any?> {
        val days = args.optInt("days", 7).coerceIn(1, 90)
        val requested = if (args.has("metrics")) metricNames(args) else listOf(metric("steps"))
        val granted = granted()
        val declared = declared()
        val usable = requested.filter { access(it, granted, declared) == "granted" }
        if (usable.isEmpty()) {
            val notGranted = requested.filter { access(it, granted, declared) == "not_granted" }.map { it.name }
            return mapOf(
                "days" to emptyList<Any>(), "metrics" to emptyList<String>(),
                "not_granted" to notGranted,
                "note" to if (notGranted.isNotEmpty())
                    "Paseo may not read the requested metrics yet: call health.request_access while Paseo is open."
                else "This build of Paseo does not declare the requested Health Connect permissions.",
            )
        }
        val zone = ZoneId.systemDefault()
        val end = Instant.now()
        val start = end.atZone(zone).toLocalDate().minusDays((days - 1).toLong()).atStartOfDay(zone).toInstant()
        execution.check()
        val client = HealthConnectClient.getOrCreate(context)
        val byDay = sortedMapOf<Long, MutableMap<String, Any?>>()
        for (metric in usable) {
            execution.check()
            val rows: Map<Long, Any?> = try {
                if (metric.name == "sleep") sleepByDay(client, start, end, zone)
                else quantityByDay(client, metric, start, end, zone)
            } catch (error: Exception) {
                mapOf(start.toEpochMilli() to mapOf("error" to (error.message ?: error.javaClass.simpleName)))
            }
            for ((day, value) in rows) byDay.getOrPut(day) { linkedMapOf() }[metric.name] = value
        }
        val today = end.atZone(zone).toLocalDate().atStartOfDay(zone).toInstant().toEpochMilli()
        return mapOf(
            "days" to byDay.map { (day, values) ->
                mapOf("day" to day, "metrics" to values, "partial" to (day == today))
            },
            "timezone" to zone.id,
            "start" to start.toEpochMilli(),
            "end" to end.toEpochMilli(),
            "not_granted" to requested.filter { access(it, granted, declared) == "not_granted" }.map { it.name },
            "source" to "live",
        )
    }

    private suspend fun quantityByDay(client: HealthConnectClient, metric: Metric, start: Instant, end: Instant, zone: ZoneId): Map<Long, Any?> {
        val wanted = when (metric.name) {
            "steps" -> setOf(StepsRecord.COUNT_TOTAL)
            "distance" -> setOf(DistanceRecord.DISTANCE_TOTAL)
            "active_energy" -> setOf(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL)
            "resting_energy" -> setOf(BasalMetabolicRateRecord.BASAL_CALORIES_TOTAL)
            "heart_rate" -> setOf(HeartRateRecord.BPM_AVG, HeartRateRecord.BPM_MIN, HeartRateRecord.BPM_MAX)
            "resting_heart_rate" -> setOf(RestingHeartRateRecord.BPM_AVG)
            "weight" -> setOf(WeightRecord.WEIGHT_AVG)
            else -> invalid("metric \"${metric.name}\" has no daily aggregate")
        }
        val groups = client.aggregateGroupByPeriod(
            AggregateGroupByPeriodRequest(
                metrics = wanted,
                timeRangeFilter = TimeRangeFilter.between(
                    LocalDateTime.ofInstant(start, zone),
                    LocalDateTime.ofInstant(end, zone),
                ),
                timeRangeSlicer = Period.ofDays(1),
            ),
        )
        val out = linkedMapOf<Long, Any?>()
        for (group in groups) {
            val result = group.result
            val day = group.startTime.atZone(zone).toInstant().toEpochMilli()
            val value: Any? = when (metric.name) {
                "steps" -> result[StepsRecord.COUNT_TOTAL]
                "distance" -> result[DistanceRecord.DISTANCE_TOTAL]?.let { round1(it.inMeters) }
                "active_energy" -> result[ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL]?.let { round1(it.inKilocalories) }
                "resting_energy" -> result[BasalMetabolicRateRecord.BASAL_CALORIES_TOTAL]?.let { round1(it.inKilocalories) }
                "heart_rate" -> result[HeartRateRecord.BPM_AVG]?.let { avg ->
                    mapOf(
                        "average" to round1(avg.toDouble()),
                        "min" to result[HeartRateRecord.BPM_MIN]?.let { round1(it.toDouble()) },
                        "max" to result[HeartRateRecord.BPM_MAX]?.let { round1(it.toDouble()) },
                    )
                }
                "resting_heart_rate" -> result[RestingHeartRateRecord.BPM_AVG]?.let { round1(it.toDouble()) }
                "weight" -> result[WeightRecord.WEIGHT_AVG]?.let { round1(it.inKilograms) }
                else -> null
            }
            if (value != null) out[day] = value
        }
        return out
    }

    private suspend fun sleepByDay(client: HealthConnectClient, start: Instant, end: Instant, zone: ZoneId): Map<Long, Any?> {
        // A night that began the evening before the window still counts for its part inside it.
        val sessions = client.readRecords(
            ReadRecordsRequest(SleepSessionRecord::class, TimeRangeFilter.between(start.minus(Duration.ofDays(1)), end)),
        ).records
        val spans = sessions.flatMap { session ->
            if (session.stages.isEmpty()) listOf(session.startTime to session.endTime)
            else session.stages.filter { it.stage in asleepStages }.map { it.startTime to it.endTime }
        }
        val seconds = sortedMapOf<Long, Long>()
        for ((from, to) in spans) {
            var cursor = maxOf(from, start)
            val stop = minOf(to, end)
            while (cursor < stop) {
                val dayStart = cursor.atZone(zone).toLocalDate().atStartOfDay(zone)
                val chunkEnd = minOf(dayStart.plusDays(1).toInstant(), stop)
                val key = dayStart.toInstant().toEpochMilli()
                seconds[key] = (seconds[key] ?: 0L) + Duration.between(cursor, chunkEnd).seconds
                cursor = chunkEnd
            }
        }
        return seconds.filterValues { it > 0 }.mapValues { round1(it.value / 3600.0) }
    }

    private suspend fun writeSample(args: JSONObject, execution: ExecutionContext): Map<String, Any?> {
        val metric = args.text("metric")
        val recordClass = writeMetrics[metric]
            ?: unsupported("Only one approved steps/distance/active_energy/weight/sleep sample may be saved")
        val start = Instant.ofEpochMilli(args.getLong("start"))
        val end = if (args.has("end")) Instant.ofEpochMilli(args.getLong("end")) else start
        if (metric == "sleep" && !end.isAfter(start)) invalid("Sleep requires a time interval")
        if (end.isAfter(Instant.now()) || Duration.between(start, end).toHours() > 24)
            invalid("Health write must be in the past and at most 24 hours")
        val writePermission = HealthPermission.getWritePermission(recordClass)
        val granted = granted()
        val declared = declared()
        if (writePermission !in declared)
            unsupported("This build of Paseo does not declare the Health Connect write permission for $metric.")
        if (writePermission !in granted)
            throw NativeFailure("permission_denied", "Paseo may not write $metric yet: call health.request_access while Paseo is open.")
        execution.check()
        val record = buildWriteRecord(metric, start, end, args)
        execution.check()
        val response = HealthConnectClient.getOrCreate(context).insertRecords(listOf(record))
        return mapOf(
            "saved" to true,
            "id" to response.recordIdsList.firstOrNull(),
            "metric" to metric,
            "source" to "Health Connect",
        )
    }

    private fun buildWriteRecord(metric: String, start: Instant, end: Instant, args: JSONObject): Record {
        val maximum = mapOf("steps" to 200_000.0, "distance" to 1_000_000.0, "active_energy" to 50_000.0, "weight" to 1000.0)[metric]!!
        val metadata = Metadata.manualEntry()
        return when (metric) {
            "steps" -> {
                val value = finite(args.optDouble("value", Double.NaN), maximum)
                if (value != value.toLong().toDouble()) invalid("Steps must be a whole number")
                StepsRecord(start, null, end, null, value.toLong(), metadata)
            }
            "distance" -> DistanceRecord(start, null, end, null, Length.meters(finite(args.optDouble("value", Double.NaN), maximum)), metadata)
            "active_energy" -> ActiveCaloriesBurnedRecord(start, null, end, null, Energy.kilocalories(finite(args.optDouble("value", Double.NaN), maximum)), metadata)
            "weight" -> {
                val value = finite(args.optDouble("value", Double.NaN), maximum)
                if (value <= 0 || end != start) invalid("Weight must be a positive point-in-time value")
                WeightRecord(start, null, Mass.kilograms(value), metadata)
            }
            "sleep" -> SleepSessionRecord(start, null, end, null, metadata)
            else -> unsupported("Only one approved steps/distance/active_energy/weight/sleep sample may be saved")
        }
    }

    private fun finite(value: Double, maximum: Double): Double {
        if (!value.isFinite() || value < 0 || value > maximum) invalid("Health amount outside safe bounds")
        return value
    }

    private fun round1(value: Double): Double = Math.round(value * 10) / 10.0

    private fun b64(text: String): String = Base64.getUrlEncoder().withoutPadding().encodeToString(text.toByteArray())
    private fun unb64(text: String): String? = runCatching { String(Base64.getUrlDecoder().decode(text)) }.getOrNull()

    private val sourceLabels = mutableMapOf<String, String?>()
    private fun sourceJson(packageName: String): Map<String, Any?> {
        val label = sourceLabels.getOrPut(packageName) {
            runCatching {
                context.packageManager.getApplicationLabel(
                    context.packageManager.getApplicationInfo(packageName, 0),
                ).toString()
            }.getOrNull()
        }
        return mapOf("name" to (label ?: packageName), "package" to packageName)
    }

    private fun deviceJson(device: Device): Map<String, Any?> {
        val kind = when (device.type) {
            Device.TYPE_WATCH -> "watch"; Device.TYPE_PHONE -> "phone"; Device.TYPE_SCALE -> "scale"
            Device.TYPE_RING -> "ring"; Device.TYPE_HEAD_MOUNTED -> "head_mounted"
            Device.TYPE_FITNESS_BAND -> "fitness_band"; Device.TYPE_CHEST_STRAP -> "chest_strap"
            Device.TYPE_SMART_DISPLAY -> "smart_display"; else -> null
        }
        return buildMap {
            device.manufacturer?.let { put("manufacturer", it) }
            device.model?.let { put("model", it) }
            kind?.let { put("type", it) }
        }
    }

    private fun recordJson(record: Record, metric: Metric): Map<String, Any?> {
        val (start, end) = timeOf(record)
        return buildMap {
            put("id", record.metadata.id)
            put("start", start.toEpochMilli())
            put("end", end.toEpochMilli())
            put("source", sourceJson(record.metadata.dataOrigin.packageName))
            record.metadata.device?.let { put("device", deviceJson(it)) }
            put("metadata", mapOf("last_modified" to record.metadata.lastModifiedTime.toEpochMilli()))
            for ((key, value) in fields(record)) put(key, value)
            metric.unit?.let { put("unit", it) }
        }
    }

    private fun timeOf(record: Record): Pair<Instant, Instant> = when (record) {
        is StepsRecord -> record.startTime to record.endTime
        is DistanceRecord -> record.startTime to record.endTime
        is ActiveCaloriesBurnedRecord -> record.startTime to record.endTime
        is HeartRateRecord -> record.startTime to record.endTime
        is SleepSessionRecord -> record.startTime to record.endTime
        is RestingHeartRateRecord -> record.time to record.time
        is WeightRecord -> record.time to record.time
        is BasalMetabolicRateRecord -> record.time to record.time
        else -> record.metadata.lastModifiedTime to record.metadata.lastModifiedTime
    }

    private fun fields(record: Record): Map<String, Any?> = when (record) {
        is StepsRecord -> mapOf("value" to record.count)
        is DistanceRecord -> mapOf("value" to record.distance.inMeters)
        is ActiveCaloriesBurnedRecord -> mapOf("value" to record.energy.inKilocalories)
        is RestingHeartRateRecord -> mapOf("value" to record.beatsPerMinute)
        is WeightRecord -> mapOf("value" to record.weight.inKilograms)
        is BasalMetabolicRateRecord -> mapOf("value" to record.basalMetabolicRate.inKilocaloriesPerDay)
        is HeartRateRecord -> mapOf("samples" to record.samples.map { mapOf("time" to it.time.toEpochMilli(), "value" to it.beatsPerMinute) })
        is SleepSessionRecord -> {
            val out = linkedMapOf<String, Any?>()
            record.title?.let { out["title"] = it }
            record.notes?.let { out["notes"] = it }
            out["stages"] = record.stages.map {
                mapOf("start" to it.startTime.toEpochMilli(), "end" to it.endTime.toEpochMilli(), "stage" to it.stage)
            }
            out
        }
        else -> emptyMap()
    }
}
