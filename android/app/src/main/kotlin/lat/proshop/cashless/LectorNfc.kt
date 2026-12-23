package lat.proshop.cashless

import android.app.Activity
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.TagLostException
import android.nfc.tech.MifareUltralight
import android.nfc.tech.NfcA
import android.nfc.tech.TagTechnology
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import java.io.IOException
import java.util.concurrent.Executors

/**
 * Lee y graba los chips NTAG/Ultralight página por página, sin pasar por el lector NDEF de Android:
 * en algunos celulares ese paso falla con chips sin formato y la manilla parece vacía.
 * Lo que queda grabado sigue siendo NDEF normal (cualquier celular abre el enlace de saldo).
 */
class LectorNfc(private val act: Activity, mensajero: BinaryMessenger) : NfcAdapter.ReaderCallback {
    private val canal = MethodChannel(mensajero, "cashless/nfc")
    private val principal = Handler(Looper.getMainLooper())
    private val hilo = Executors.newSingleThreadExecutor()
    private val candado = Any()
    @Volatile private var actual: Tag? = null
    @Volatile private var grabando = false
    private var con: Enlace? = null
    private var paso = ""
    private val espacios = HashMap<String, Int>()

    init {
        canal.setMethodCallHandler { c, r ->
            when (c.method) {
                "empezar" -> r.success(empezar())
                "grabar" -> {
                    val uid = c.argument<String>("uid")!!
                    val ndef = c.argument<ByteArray>("ndef")!!
                    hilo.execute {
                        val err = grabar(uid, ndef)
                        principal.post { r.success(err) }
                    }
                }
                else -> r.notImplemented()
            }
        }
    }

    private fun empezar(): Boolean {
        val a = NfcAdapter.getDefaultAdapter(act) ?: return false
        if (!a.isEnabled) return false
        val extra = Bundle().apply { putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, 600) }
        a.enableReaderMode(act, this,
            NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK or NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS, extra)
        return true
    }

    override fun onTagDiscovered(tag: Tag) {
        actual = tag
        // Volvió a acercarse la manilla que se estaba grabando: la grabación sigue sola.
        if (grabando) return
        val uid = hex(tag.id)
        var rechazos = 0
        val datos: Map<String, Any?>? = synchronized(candado) {
            var d: Map<String, Any?>? = null
            for (i in 0 until 4) {
                try {
                    d = leer(tag, uid, i)
                    break
                } catch (e: Exception) {
                    Log.i(TAG, "..${uid.takeLast(12).take(4)} lectura ${i + 1} falló en $paso: ${e.javaClass.simpleName} ${e.message}")
                    // Contesta la cabecera pero niega los datos: tiene la memoria protegida con clave.
                    if (paso == "leer 4" && e !is TagLostException) rechazos++
                    SystemClock.sleep(40)
                }
            }
            d
        }
        if (datos == null) synchronized(candado) { try { diagnosticar(tag, uid) } catch (e: Exception) { Log.i(TAG, "diag error: ${e.message}") } }
        principal.post { if (datos != null) canal.invokeMethod("chip", datos) else canal.invokeMethod("fallo", rechazos == 4) }
    }

    /** Solo lectura: averigua qué chip es y por qué falla la lectura de datos. Queda en el registro (CashlessNfc). */
    private fun diagnosticar(tag: Tag, uid: String) {
        val u = uid.takeLast(12).take(4)
        Log.i(TAG, "..$u DIAG techs=${tag.techList.joinToString { it.substringAfterLast('.') }}")
        val na = NfcA.get(tag)
        if (na != null) Log.i(TAG, "..$u DIAG nfca sak=${na.sak} atqa=${hex(na.atqa)}")
        val mu = MifareUltralight.get(tag)
        if (mu != null) Log.i(TAG, "..$u DIAG ul type=${mu.type}")
        // GET_VERSION (0x60): dice el modelo exacto del chip.
        probar(tag, "version", byteArrayOf(0x60))
        // READ de la página 4: muestra la respuesta cruda o el rechazo (NAK) del chip.
        probar(tag, "read04", byteArrayOf(0x30, 0x04))
        // FAST_READ 04..04: otra forma de leer, por si el chip no acepta READ normal.
        probar(tag, "fastread04", byteArrayOf(0x3A, 0x04, 0x04))
        // READ de una página de configuración típica de NTAG (0x29): si existe, es NTAG.
        probar(tag, "read29", byteArrayOf(0x30, 0x29))
    }

    private fun probar(tag: Tag, que: String, orden: ByteArray) {
        val u = hex(tag.id).takeLast(12).take(4)
        val n = NfcA.get(tag) ?: return
        try {
            if (!n.isConnected) n.connect()
            n.timeout = 800
            val r = n.transceive(orden)
            Log.i(TAG, "..$u DIAG $que -> ${hex(r)} (${r.size}b)")
        } catch (e: Exception) {
            Log.i(TAG, "..$u DIAG $que -> ${e.javaClass.simpleName} ${e.message}")
        } finally {
            try { n.close() } catch (_: Exception) {}
        }
    }

    // ---------- lectura ----------
    private fun leer(tag: Tag, uid: String, intento: Int): Map<String, Any?> {
        if (NfcA.get(tag)?.sak?.toInt() != 0) return mapOf("uid" to uid, "cap" to 0, "ndef" to null)
        val n = conectar(tag, intento)
        val cab = paginas(n, 0)
        val cc = cab.copyOfRange(12, 16)
        val cap = espacio(tag, uid, cc, intento)
        val ndef = if (cc[0] == 0xE1.toByte()) mensaje(con!!, cap) else null
        Log.i(TAG, "..${uid.takeLast(12).take(4)} leído con ${con!!.nombre} en ${intento + 1}: cc=${hex(cc)} lock=${hex(cab.copyOfRange(10, 12))} cap=$cap ndef=${ndef?.size ?: -1}")
        return mapOf("uid" to uid, "cap" to cap, "ndef" to ndef)
    }

    /** Conexión con el chip: por la vía propia de los Ultralight o, si falla, por la general. */
    private class Enlace(val tag: Tag, val ul: MifareUltralight?, val a: NfcA?) {
        val tec: TagTechnology get() = ul ?: a!!
        val nombre get() = if (ul != null) "UL" else "A"
        fun leer(p: Int): ByteArray = ul?.readPages(p) ?: a!!.transceive(byteArrayOf(0x30, p.toByte()))
        fun grabar(p: Int, d: ByteArray) {
            if (ul != null) return ul.writePage(p, d)
            val r = a!!.transceive(byteArrayOf(0xA2.toByte(), p.toByte()) + d)
            if (r.size == 1 && (r[0].toInt() and 0x0F) != 0x0A) throw IOException("rechazada")
        }
        fun orden(b: ByteArray): ByteArray = ul?.transceive(b) ?: a!!.transceive(b)
    }

    /** [intento] 0 aprovecha la conexión abierta; los siguientes la rehacen, alternando la vía. */
    private fun conectar(tag: Tag, intento: Int): Enlace {
        val c = con
        if (intento == 0 && c != null && c.tag === tag && c.tec.isConnected) return c
        paso = "conectar"
        // Solo se cierra si es la misma manilla: cerrar una anterior puede cortar la que se acaba de acercar.
        if (c != null && c.tag === tag) try { c.tec.close() } catch (_: Exception) {}
        con = null
        val ul = if (intento % 3 != 2) MifareUltralight.get(tag) else null
        val n = Enlace(tag, ul, if (ul == null) NfcA.get(tag) else null)
        n.tec.connect()
        ul?.let { it.timeout = 600 } ?: run { n.a?.timeout = 600 }
        con = n
        return n
    }

    /** READ: cuatro páginas (16 bytes) desde [p]. */
    private fun paginas(n: Enlace, p: Int): ByteArray {
        paso = "leer $p"
        val r = n.leer(p)
        if (r.size < 16) throw IOException("lectura corta")
        return r.copyOf(16)
    }

    /** Bytes que admite el chip desde la página 4. Nunca se escribe más allá: ahí están sus páginas de configuración. */
    private fun espacio(tag: Tag, uid: String, cc: ByteArray, intento: Int): Int {
        espacios[uid]?.let { return it }
        // Android ya reconoce el Ultralight C: no hace falta preguntarle nada al chip.
        if (MifareUltralight.get(tag)?.type == MifareUltralight.TYPE_ULTRALIGHT_C) {
            espacios[uid] = 144
            return 144
        }
        paso = "modelo"
        val v = consulta(tag, byteArrayOf(0x60), intento)
        if (v != null && v.size >= 8) {
            val cap = when (v[6].toInt()) {
                0x0B -> 48
                0x0E -> 128
                0x0F -> 144
                0x11 -> 496
                0x13 -> 872
                else -> 48
            }
            espacios[uid] = cap
            return cap
        }
        val c = consulta(tag, byteArrayOf(0x1A, 0x00), intento)
        conectar(tag, intento + 1)
        if (c != null && c.size >= 9 && c[0] == 0xAF.toByte()) { // Ultralight C
            espacios[uid] = 144
            return 144
        }
        return if (cc[0] == 0xE1.toByte()) (cc[2].toInt() and 0xFF) * 8 else 48
    }

    /** Orden que algunos modelos no conocen: si la rechazan, hay que volver a conectar. */
    private fun consulta(tag: Tag, orden: ByteArray, intento: Int): ByteArray? = try {
        val r = con!!.orden(orden)
        if (r.size < 2) { conectar(tag, intento + 1); null } else r
    } catch (_: IOException) {
        conectar(tag, intento + 1)
        null
    }

    /** Busca el mensaje NDEF. Vacío o a medio grabar = null. */
    private fun mensaje(n: Enlace, cap: Int): ByteArray? {
        var b = ByteArray(0)
        fun hasta(total: Int): Boolean {
            if (total > cap) return false
            while (b.size < total) b += paginas(n, 4 + b.size / 4)
            return true
        }
        var i = 0
        while (hasta(i + 2)) {
            val t = b[i].toInt() and 0xFF
            if (t == 0x00) { i++; continue }
            if (t == 0xFE) return null
            var largo = b[i + 1].toInt() and 0xFF
            var ini = i + 2
            if (largo == 0xFF) {
                if (!hasta(i + 4)) return null
                largo = ((b[i + 2].toInt() and 0xFF) shl 8) or (b[i + 3].toInt() and 0xFF)
                ini = i + 4
            }
            if (t == 0x03) return if (largo == 0 || !hasta(ini + largo)) null else b.copyOfRange(ini, ini + largo)
            i = ini + largo
        }
        return null
    }

    // ---------- grabación ----------
    /** Graba y vuelve a leer para comprobarlo. Si la manilla se mueve, la espera unos segundos. null = quedó bien. */
    private fun grabar(uid: String, ndef: ByteArray): String? {
        grabando = true
        try {
            return synchronized(candado) { insistir(uid, ndef) }
        } finally {
            grabando = false
        }
    }

    private fun insistir(uid: String, ndef: ByteArray): String? {
        val fin = SystemClock.elapsedRealtime() + 3500
        var intentos = 0
        while (true) {
            val tag = actual
            if (tag != null && hex(tag.id) == uid) {
                try {
                    intentos++
                    val err = escribir(tag, uid, ndef, intentos - 1)
                    Log.i(TAG, "..${uid.takeLast(12).take(4)} grabado con ${con?.nombre} en $intentos: ${err ?: "bien"}")
                    return err
                } catch (e: Exception) {
                    Log.i(TAG, "..${uid.takeLast(12).take(4)} grabar $intentos falló en $paso: ${e.javaClass.simpleName} ${e.message}")
                }
            }
            if (SystemClock.elapsedRealtime() > fin) return "la manilla se movió antes de terminar"
            SystemClock.sleep(60)
        }
    }

    private fun escribir(tag: Tag, uid: String, ndef: ByteArray, intento: Int): String? {
        if (NfcA.get(tag)?.sak?.toInt() != 0) return "este tipo de chip no guarda datos"
        val n = conectar(tag, intento)
        val cab = paginas(n, 0)
        val cc = cab.copyOfRange(12, 16)
        val cap = espacio(tag, uid, cc, intento)
        val largo = if (ndef.size < 0xFF) byteArrayOf(ndef.size.toByte()) else byteArrayOf(0xFF.toByte(), (ndef.size shr 8).toByte(), ndef.size.toByte())
        var b = byteArrayOf(0x03) + largo + ndef
        if (b.size > cap) return "el chip no tiene espacio"
        if (b.size < cap) b += 0xFE.toByte()
        b = b.copyOf((b.size + 3) / 4 * 4)
        if ((cab[10].toInt() and 0xF0) != 0 || cab[11].toInt() != 0) return "el chip está bloqueado contra escritura"
        val c = con!!
        if (cc[0] == 0x00.toByte()) pagina(c, 3, byteArrayOf(0xE1.toByte(), 0x10, (cap / 8).toByte(), 0x00))
        else if (cc[0] != 0xE1.toByte()) return "el chip usa otro formato"
        // Primero «vacío», después los datos y al final el largo: si se corta, el chip queda vacío y no con datos a medias.
        pagina(c, 4, byteArrayOf(0x03, 0x00, 0xFE.toByte(), 0x00))
        for (i in 4 until b.size step 4) pagina(c, 4 + i / 4, b.copyOfRange(i, i + 4))
        pagina(c, 4, b.copyOfRange(0, 4))
        if (paginas(c, 3)[0] != 0xE1.toByte()) throw IOException("sin cabecera")
        if (mensaje(c, cap)?.contentEquals(ndef) != true) throw IOException("no coincide")
        return null
    }

    private fun pagina(n: Enlace, p: Int, d: ByteArray) {
        paso = "grabar $p"
        n.grabar(p, d)
    }

    private fun hex(b: ByteArray) = b.joinToString("") { "%02X".format(it) }

    private companion object {
        const val TAG = "CashlessNfc"
    }
}
