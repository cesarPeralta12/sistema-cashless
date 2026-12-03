package lat.proshop.cashless

import org.json.JSONObject

data class Usuario(val id: String, val nombre: String, val rol: String, val pin: Boolean = false)
data class Producto(val id: Long, val punto: String, val nombre: String, val precio: Double, val stock: Int?)
data class Estado(
    val moneda: String,
    val negocio: String,
    val puntos: List<String>,
    val metodos: List<String>,
    val productos: List<Producto>,
    val turnoAbierto: Boolean,
    val evento: String?,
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
        metodos = lista("metodos"),
        productos = productos,
        turnoAbierto = !j.isNull("miTurno") && j.has("miTurno"),
        evento = j.optJSONObject("evento")?.optString("nombre"),
    )
}

fun dinero(moneda: String, v: Double): String = "$moneda " + String.format(java.util.Locale("es", "BO"), "%,.2f", v)
