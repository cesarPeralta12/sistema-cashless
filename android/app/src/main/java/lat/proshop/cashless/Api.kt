package lat.proshop.cashless

import android.content.SharedPreferences
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

// red = true: no sabemos si la operación llegó al servidor (se reintenta con el mismo identificador).
// elegirEvento = true: la sesión no tiene evento (hay que elegir uno).
class ApiError(message: String, val status: Int = 0, val red: Boolean = false, val elegirEvento: Boolean = false) : Exception(message)

// Conexión con la API del sistema (la misma que usa el panel web). La sesión es la cookie "sid".
class Api(private val prefs: SharedPreferences) {
    var servidor: String
        get() = prefs.getString("servidor", null) ?: BuildConfig.SERVIDOR
        set(v) { prefs.edit().putString("servidor", v.trim().trimEnd('/')).apply() }

    private val jar = object : CookieJar {
        override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
            val c = cookies.firstOrNull { it.name == "sid" } ?: return
            val vivo = c.value.isNotEmpty() && c.expiresAt > System.currentTimeMillis()
            prefs.edit().putString("sid", if (vivo) c.value else null).apply()
        }
        override fun loadForRequest(url: HttpUrl): List<Cookie> {
            val v = prefs.getString("sid", null) ?: return emptyList()
            return listOf(Cookie.Builder().name("sid").value(v).hostOnlyDomain(url.host).path("/").build())
        }
    }

    private val http = OkHttpClient.Builder()
        .cookieJar(jar)
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    val conSesion get() = prefs.getString("sid", null) != null
    fun olvidarSesion() = prefs.edit().remove("sid").apply()

    private fun llamar(metodo: String, ruta: String, body: JSONObject? = null): String {
        val req = Request.Builder().url("$servidor/api/$ruta")
            .method(metodo, body?.toString()?.toRequestBody("application/json".toMediaType()) ?: if (metodo == "POST") "{}".toRequestBody("application/json".toMediaType()) else null)
            .build()
        val r = try { http.newCall(req).execute() } catch (e: IOException) {
            throw ApiError("Sin conexión con el servidor. Revisa el internet e inténtalo de nuevo.", red = true)
        }
        r.use {
            val texto = try { it.body?.string() ?: "" } catch (e: IOException) { throw ApiError("Se cortó la conexión.", red = true) }
            val tipo = it.header("Content-Type") ?: ""
            if (!tipo.contains("application/json")) throw ApiError("El servidor no está respondiendo. Inténtalo en un momento.", it.code, red = true)
            if (!it.isSuccessful) {
                if (it.code == 401 && ruta != "login") olvidarSesion()
                val j = runCatching { JSONObject(texto) }.getOrNull()
                val msg = j?.optString("error")
                throw ApiError(if (msg.isNullOrBlank()) "Error del servidor (${it.code})." else msg, it.code, elegirEvento = j?.optBoolean("elegirEvento") == true)
            }
            return texto
        }
    }

    fun get(ruta: String) = JSONObject(llamar("GET", ruta))
    fun getLista(ruta: String) = JSONArray(llamar("GET", ruta))
    fun post(ruta: String, body: JSONObject = JSONObject()) = JSONObject(llamar("POST", ruta, body))
    fun put(ruta: String, body: JSONObject = JSONObject()) = JSONObject(llamar("PUT", ruta, body))
}
