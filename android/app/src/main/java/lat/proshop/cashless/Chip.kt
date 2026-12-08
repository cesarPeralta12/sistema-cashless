package lat.proshop.cashless

import android.net.Uri
import android.nfc.NdefMessage
import android.nfc.NdefRecord
import android.nfc.Tag
import android.nfc.tech.Ndef
import android.nfc.tech.NdefFormatable

// Número de serie del chip en hexadecimal (identifica la manilla en el servidor).
fun uidDe(tag: Tag) = tag.id.joinToString("") { "%02X".format(it) }

// Graba en el chip el enlace de consulta de saldo (el mismo del QR impreso):
// si el cliente acerca la manilla a su propio celular, se abre su saldo.
// No bloquea el chip: se puede volver a grabar. Devuelve null si salió bien, o el motivo.
fun grabarEnlace(tag: Tag, url: String): String? {
    val msg = NdefMessage(arrayOf(NdefRecord.createUri(url)))
    return try {
        val ndef = Ndef.get(tag)
        if (ndef != null) {
            ndef.connect()
            try {
                if (!ndef.isWritable) return "el chip está bloqueado contra escritura"
                if (ndef.maxSize < msg.byteArrayLength) return "el chip no tiene espacio"
                ndef.writeNdefMessage(msg)
            } finally { runCatching { ndef.close() } }
            null
        } else {
            val f = NdefFormatable.get(tag)
            if (f != null) {
                f.connect()
                try { f.format(msg) } finally { runCatching { f.close() } }
                null
            } else grabarUltralight(tag, msg.toByteArray())
        }
    } catch (e: Exception) {
        "se retiró el chip antes de terminar"
    }
}

// Chips NTAG/Ultralight sin formato (vienen en blanco): se escribe a mano la cabecera NDEF y el mensaje.
private fun grabarUltralight(tag: Tag, ndef: ByteArray): String? {
    val ul = android.nfc.tech.MifareUltralight.get(tag) ?: return "el chip no admite enlaces"
    ul.connect()
    try {
        // Tamaño de datos según el modelo (respuesta a GET_VERSION): NTAG213 144 B, NTAG215 496 B, NTAG216 872 B.
        val ver = runCatching { ul.transceive(byteArrayOf(0x60)) }.getOrNull()
        val cc2: Byte = when (ver?.getOrNull(6)?.toInt()) { 0x11 -> 0x3E; 0x13 -> 0x6D; else -> 0x12 }
        val tlv = byteArrayOf(0x03, ndef.size.toByte()) + ndef + byteArrayOf(0xFE.toByte())
        if (ndef.size > 250 || tlv.size > (cc2.toInt() and 0xFF) * 8) return "el chip no tiene espacio"
        val cc = ul.readPages(3).copyOfRange(0, 4)
        if (cc[0] == 0.toByte()) ul.writePage(3, byteArrayOf(0xE1.toByte(), 0x10, cc2, 0x00))
        val datos = tlv + ByteArray((4 - tlv.size % 4) % 4)
        for (i in datos.indices step 4) ul.writePage(4 + i / 4, datos.copyOfRange(i, i + 4))
        return null
    } finally { runCatching { ul.close() } }
}

// Código de manilla desde el texto de un QR: el enlace de consulta (…/saldo.html?c=000123&k=…) o solo el número.
fun codDeQr(texto: String): String? {
    val t = texto.trim()
    val c = runCatching { Uri.parse(t).getQueryParameter("c") }.getOrNull() ?: t
    val limpio = c.filter(Char::isLetterOrDigit)
    if (limpio.isEmpty() || limpio.length > 12) return null
    return if (limpio.all(Char::isDigit)) limpio.padStart(6, '0') else limpio.uppercase()
}

fun codDeNumero(n: Long) = n.toString().padStart(6, '0')
