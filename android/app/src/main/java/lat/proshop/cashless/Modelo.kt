package lat.proshop.cashless

import org.json.JSONObject

data class Usuario(val id: String, val nombre: String, val rol: String, val pin: Boolean = false)
data class Evento(val id: Long, val nombre: String, val lugar: String, val cerrado: Boolean, val moneda: String, val ipass: Boolean = false)
// Manilla leída por su chip.
data class Mov(val t: Long, val tipo: String, val monto: Double, val punto: String, val op: String, val detalle: String)
data class Manilla(val cod: String, val est: String, val cli: String, val tipo: String, val saldo: Double, val cortesia: Double, val moneda: String,
                   val doc: String = "", val tel: String = "", val entrada: String = "", val chip: String = "", val movs: List<Mov> = emptyList())
data class PuntoInfo(val nombre: String, val tipo: String, val abierto: Boolean, val operadores: List<String>)
data class Producto(val id: Long, val punto: String, val nombre: String, val precio: Double, val stock: Int?)
data class Estado(
    val moneda: String,
    val negocio: String,
    val puntos: List<String>,
    val puntosInfo: List<PuntoInfo>,
    val metodos: List<String>,
    val tipos: List<String>,
    val productos: List<Producto>,
    val turnoAbierto: Boolean,
    val evento: Evento?,
    val eventos: List<Evento>,
)

object Roles {
    val cobrar = setOf("admin", "punto")
    val recargar = setOf("admin", "caja")
    val manillas = setOf("admin", "caja", "supervisor")
}

fun leerEstado(j: JSONObject): Estado {
    fun lista(k: String) = j.optJSONArray(k)?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
    val pr = j.optJSONArray("productos")
    val productos = (0 until (pr?.length() ?: 0)).map {
        val p = pr!!.getJSONObject(it)
        Producto(p.getLong("id"), p.getString("punto"), p.getString("nombre"), p.getDouble("precio"), if (p.isNull("stock")) null else p.getInt("stock"))
    }
    return Estado(
        moneda = j.optString("moneda", "Bs"),
        negocio = j.optJSONObject("marca")?.optString("nombre") ?: "Cashless",
        puntos = lista("puntos"),
        puntosInfo = j.optJSONArray("puntosInfo")?.let { a -> (0 until a.length()).map { i ->
            val p = a.getJSONObject(i)
            val ops = p.optJSONArray("operadores")
            PuntoInfo(p.getString("nombre"), p.optString("tipo", "venta"), p.optBoolean("abierto", true),
                (0 until (ops?.length() ?: 0)).map { ops!!.get(it).toString() })
        } } ?: emptyList(),
        metodos = lista("metodos"),
        tipos = lista("tipos"),
        productos = productos,
        turnoAbierto = !j.isNull("miTurno") && j.has("miTurno"),
        evento = j.optJSONObject("evento")?.let(::leerEvento),
        eventos = j.optJSONArray("eventos")?.let { a -> (0 until a.length()).map { leerEvento(a.getJSONObject(it)) } } ?: emptyList(),
    )
}

fun leerEvento(e: JSONObject) = Evento(e.getLong("id"), e.getString("nombre"), e.optString("lugar"), !e.isNull("fin"), e.optString("moneda", "Bs"),
    e.has("ipass") && !e.isNull("ipass"))
fun leerManilla(j: JSONObject, moneda: String): Manilla {
    fun txt(k: String) = if (j.isNull(k)) "" else j.optString(k)
    val mv = j.optJSONArray("movs")
    val movs = (0 until (mv?.length() ?: 0)).map { mv!!.getJSONObject(it) }.map {
        Mov(it.optLong("t"), it.optString("tipo"), it.optDouble("monto", 0.0), if (it.isNull("punto")) "" else it.optString("punto"),
            if (it.isNull("op")) "" else it.optString("op"), if (it.isNull("detalle")) "" else it.optString("detalle"))
    }
    return Manilla(j.getString("cod"), j.getString("est"), txt("cli"), txt("tipo"), j.optDouble("saldo", 0.0), j.optDouble("cortesia", 0.0),
        j.optString("moneda", moneda), txt("doc"), txt("tel"), txt("entrada"), txt("chip"), movs)
}

fun dinero(moneda: String, v: Double): String = "$moneda " + String.format(java.util.Locale("es", "BO"), "%,.2f", v)
