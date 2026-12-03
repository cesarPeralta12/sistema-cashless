package lat.proshop.cashless

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val Azul = Color(0xFF2457D6)
private val Ambar = Color(0xFFF5A524)
private val Verde = Color(0xFF14804A)
private val Rojo = Color(0xFFC8352B)

@Composable
fun CashlessApp(m: AppModel) {
    MaterialTheme(colorScheme = lightColorScheme(primary = Azul, secondary = Ambar)) {
        Surface(Modifier.fillMaxSize()) {
            when (m.pantalla.value) {
                Pantalla.Cargando -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
                Pantalla.Servidor -> PantallaServidor(m)
                Pantalla.Ingreso -> PantallaIngreso(m)
                Pantalla.Inicio -> PantallaInicio(m)
            }
            m.aviso.value?.let { txt ->
                AlertDialog(onDismissRequest = { m.aviso.value = null }, text = { Text(txt) },
                    confirmButton = { TextButton(onClick = { m.aviso.value = null }) { Text("Entendido") } })
            }
            m.espera.value?.let { EsperaManilla(m, it) }
            m.resultado.value?.let { VerResultado(m, it) }
        }
    }
}

@Composable
fun Pagina(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
}

@Composable
fun Titulo(t: String, d: String? = null) {
    Column {
        Text(t, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        if (d != null) Text(d, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun BotonGrande(t: String, enabled: Boolean = true, onClick: () -> Unit) {
    Button(onClick = onClick, enabled = enabled, modifier = Modifier.fillMaxWidth().height(56.dp)) { Text(t, fontSize = 17.sp) }
}

@Composable
fun Campo(label: String, v: String, onChange: (String) -> Unit, tipo: KeyboardType = KeyboardType.Text, oculto: Boolean = false) {
    OutlinedTextField(v, onChange, label = { Text(label) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
        visualTransformation = if (oculto) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = tipo))
}

@Composable
fun <T> Opciones(ops: List<T>, sel: T?, texto: (T) -> String = { it.toString() }, onSel: (T) -> Unit) {
    ops.chunked(3).forEach { fila ->
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            fila.forEach { o -> FilterChip(selected = o == sel, onClick = { onSel(o) }, label = { Text(texto(o)) }) }
        }
    }
}

// ---------- servidor ----------
@Composable
fun PantallaServidor(m: AppModel) {
    var url by remember { mutableStateOf(m.api.servidor) }
    Pagina {
        Titulo("Servidor", "Dirección del sistema cashless.")
        Campo("Dirección", url, { url = it }, KeyboardType.Uri)
        BotonGrande("Conectar", url.startsWith("http")) { m.guardarServidor(url) }
    }
}

// ---------- ingreso ----------
@Composable
fun PantallaIngreso(m: AppModel) {
    var sel by remember { mutableStateOf<Usuario?>(null) }
    var clave by remember { mutableStateOf("") }
    Pagina {
        Spacer(Modifier.height(24.dp))
        Box(Modifier.size(64.dp).background(Azul, RoundedCornerShape(16.dp)), Alignment.Center) {
            Icon(Icons.Default.Nfc, null, tint = Ambar, modifier = Modifier.size(36.dp))
        }
        Titulo("Iniciar sesión", "Elige tu usuario.")
        if (m.usuarios.value.isEmpty()) Text("No hay usuarios activos de cobro, caja o supervisión.")
        m.usuarios.value.forEach { u ->
            val activo = sel?.id == u.id
            OutlinedCard(Modifier.fillMaxWidth().clickable { sel = u; clave = "" },
                colors = CardDefaults.outlinedCardColors(containerColor = if (activo) Azul.copy(alpha = .08f) else Color.Transparent)) {
                Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Default.Person, null); Spacer(Modifier.width(10.dp))
                    Column { Text(u.nombre, fontWeight = FontWeight.SemiBold); Text(nombreRol(u.rol), fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
            }
        }
        sel?.let { u ->
            Campo(if (u.pin) "PIN" else "Contraseña", clave, { clave = it }, if (u.pin) KeyboardType.NumberPassword else KeyboardType.Password, oculto = true)
            BotonGrande(if (m.ocupado.value) "Ingresando…" else "Ingresar", clave.isNotEmpty() && !m.ocupado.value) { m.ingresar(u, clave) }
        }
        TextButton(onClick = { m.pantalla.value = Pantalla.Servidor }) { Text("Servidor: ${m.api.servidor}", fontSize = 12.sp) }
    }
}

fun nombreRol(r: String) = when (r) {
    "admin" -> "Administrador"; "supervisor" -> "Supervisor"; "caja" -> "Caja / Recepción"; "punto" -> "Punto de consumo"; else -> r
}

// ---------- inicio ----------
@Composable
fun PantallaInicio(m: AppModel) {
    val yo = m.yo.value ?: return
    val secciones = buildList {
        if (yo.rol in Roles.cobrar) add(Seccion.Cobrar)
        if (yo.rol in Roles.recargar) add(Seccion.Recargar)
        if (yo.rol in Roles.manillas) add(Seccion.Manillas)
    }
    Scaffold(
        topBar = {
            Row(Modifier.fillMaxWidth().background(Color(0xFF111827)).padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(m.estado.value?.negocio ?: "Cashless", color = Color.White, fontWeight = FontWeight.Bold)
                    Text("${yo.nombre}${m.estado.value?.evento?.let { " · $it" } ?: ""}", color = Color(0xFF94A0B8), fontSize = 12.sp)
                }
                IconButton(onClick = { m.refrescar() }) { Icon(Icons.Default.Refresh, "Actualizar", tint = Color.White) }
                IconButton(onClick = { m.salir() }) { Icon(Icons.Default.Logout, "Salir", tint = Color.White) }
            }
        },
        bottomBar = {
            if (secciones.size > 1) NavigationBar {
                secciones.forEach { s ->
                    NavigationBarItem(selected = m.seccion.value == s, onClick = { m.seccion.value = s },
                        icon = { Icon(when (s) { Seccion.Cobrar -> Icons.Default.PointOfSale; Seccion.Recargar -> Icons.Default.AccountBalanceWallet; Seccion.Manillas -> Icons.Default.Nfc }, null) },
                        label = { Text(s.name) })
                }
            }
        },
    ) { pad ->
        Box(Modifier.padding(pad)) {
            Column {
                if (!m.hayNfc.value) Banda("Este teléfono no tiene NFC: no puede leer manillas.")
                else if (!m.nfcActivo.value) Banda("Activa el NFC en los ajustes del teléfono.")
                when (m.seccion.value) {
                    Seccion.Cobrar -> PantallaCobro(m)
                    Seccion.Recargar -> PantallaRecarga(m)
                    Seccion.Manillas -> PantallaManillas(m)
                }
            }
        }
    }
}

@Composable
fun Banda(t: String) {
    Text(t, Modifier.fillMaxWidth().background(Rojo).padding(10.dp), color = Color.White, textAlign = TextAlign.Center)
}

// ---------- cobro ----------
@Composable
fun PantallaCobro(m: AppModel) {
    val e = m.estado.value ?: return
    var punto by remember { mutableStateOf(e.puntos.firstOrNull()) }
    var carrito by remember { mutableStateOf(mapOf<Long, Int>()) }
    var libre by remember { mutableStateOf("") }
    val lista = e.productos.filter { it.punto == punto }
    val total = if (lista.isNotEmpty()) carrito.entries.sumOf { (id, c) -> (lista.find { it.id == id }?.precio ?: 0.0) * c } else libre.replace(',', '.').toDoubleOrNull() ?: 0.0
    Pagina {
        Titulo("Cobrar")
        if (e.puntos.isEmpty()) { Text("No hay puntos de venta. Créalos en el panel."); return@Pagina }
        if (e.puntos.size > 1) Opciones(e.puntos, punto) { punto = it; carrito = emptyMap() }
        if (lista.isEmpty()) {
            Campo("Monto (${e.moneda})", libre, { libre = it }, KeyboardType.Decimal)
        } else {
            lista.forEach { p ->
                val c = carrito[p.id] ?: 0
                val agotado = p.stock != null && c >= p.stock
                OutlinedCard(Modifier.fillMaxWidth()) {
                    Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(p.nombre, fontWeight = FontWeight.SemiBold)
                            Text(dinero(e.moneda, p.precio) + (p.stock?.let { if (it == 0) " · Agotado" else " · Quedan $it" } ?: ""), fontSize = 13.sp)
                        }
                        if (c > 0) {
                            IconButton(onClick = { carrito = carrito.toMutableMap().also { if (c > 1) it[p.id] = c - 1 else it.remove(p.id) } }) { Icon(Icons.Default.Remove, "Quitar") }
                            Text("$c", fontWeight = FontWeight.Bold)
                        }
                        IconButton(enabled = !agotado, onClick = { carrito = carrito + (p.id to c + 1) }) { Icon(Icons.Default.Add, "Agregar") }
                    }
                }
            }
        }
        Text("Total: ${dinero(e.moneda, total)}", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        BotonGrande("Cobrar ${if (total > 0) dinero(e.moneda, total) else ""}", total > 0 && punto != null) {
            m.cobrar(punto!!, if (lista.isEmpty()) emptyMap() else carrito, if (lista.isEmpty()) total else null)
            carrito = emptyMap(); libre = ""
        }
    }
}

// ---------- recarga ----------
@Composable
fun PantallaRecarga(m: AppModel) {
    val e = m.estado.value ?: return
    var monto by remember { mutableStateOf("") }
    var metodo by remember { mutableStateOf(e.metodos.firstOrNull()) }
    val v = monto.replace(',', '.').toDoubleOrNull() ?: 0.0
    Pagina {
        Titulo("Recargar")
        if (m.yo.value?.rol == "caja" && !e.turnoAbierto) Text("Abre tu turno de caja en el panel web antes de recargar.", color = Rojo)
        if (e.metodos.isEmpty()) { Text("No hay métodos de recarga. Créalos en el panel."); return@Pagina }
        Campo("Monto (${e.moneda})", monto, { monto = it }, KeyboardType.Decimal)
        Opciones(listOf(50, 100, 200, 500), null, { dinero(e.moneda, it.toDouble()).substringBefore(",") }) { monto = it.toString() }
        Text("Método", fontWeight = FontWeight.SemiBold)
        Opciones(e.metodos, metodo) { metodo = it }
        BotonGrande("Recargar ${if (v > 0) dinero(e.moneda, v) else ""}", v > 0 && metodo != null) { m.recargar(v, metodo!!); monto = "" }
    }
}

// ---------- manillas ----------
@Composable
fun PantallaManillas(m: AppModel) {
    var cod by remember { mutableStateOf("") }
    Pagina {
        Titulo("Manillas")
        BotonGrande("Consultar saldo de una manilla") { m.consultar() }
        HorizontalDivider()
        Text("Vincular chip", fontWeight = FontWeight.SemiBold)
        Text("Escribe el código impreso de la manilla y acerca su chip. Se hace una sola vez por manilla.", fontSize = 13.sp)
        Campo("Código de la manilla", cod, { cod = it.filter(Char::isLetterOrDigit) }, KeyboardType.Number)
        BotonGrande("Vincular chip", cod.isNotBlank()) { m.vincular(cod); cod = "" }
    }
}

// ---------- diálogos ----------
@Composable
fun EsperaManilla(m: AppModel, e: Espera) {
    AlertDialog(
        onDismissRequest = { m.cancelarEspera() },
        icon = { Icon(Icons.Default.Nfc, null, Modifier.size(48.dp), tint = Azul) },
        title = { Text(e.titulo, textAlign = TextAlign.Center) },
        text = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                Text(e.detalle, textAlign = TextAlign.Center)
                Spacer(Modifier.height(12.dp))
                if (m.leyendo.value) { CircularProgressIndicator(); Text("Procesando… no retires la manilla", fontSize = 13.sp) }
                else Text("Acércala a la parte trasera del teléfono.", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
        confirmButton = {},
        dismissButton = { if (!m.leyendo.value) TextButton(onClick = { m.cancelarEspera() }) { Text("Cancelar") } },
    )
}

@Composable
fun VerResultado(m: AppModel, r: Resultado) {
    AlertDialog(
        onDismissRequest = {},
        icon = { Icon(if (r.ok) Icons.Default.CheckCircle else Icons.Default.Cancel, null, Modifier.size(56.dp), tint = if (r.ok) Verde else Rojo) },
        title = { Text(r.titulo, textAlign = TextAlign.Center) },
        text = { Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) { r.lineas.forEach { Text(it, textAlign = TextAlign.Center) } } },
        confirmButton = {
            if (r.reintentar != null) TextButton(enabled = !m.ocupado.value, onClick = { r.reintentar.invoke() }) { Text("Reintentar") }
            else TextButton(onClick = { m.resultado.value = null }) { Text("Listo") }
        },
        dismissButton = { if (r.reintentar != null) TextButton(onClick = { m.resultado.value = null }) { Text("Cerrar") } },
    )
}
