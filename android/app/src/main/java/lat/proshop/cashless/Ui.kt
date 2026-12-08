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

// Tema: noche morada con degradé violeta → fucsia (como la web) y acentos vivos.
private val Azul = Color(0xFFA855F7)      // violeta principal
private val Fucsia = Color(0xFFEC4899)
private val Ambar = Color(0xFFFACC15)
private val Verde = Color(0xFF22C55E)
private val Rojo = Color(0xFFF43F5E)
private val Fondo = Color(0xFF0E0A1F)
private val Panel = Color(0xFF181233)
private val Panel2 = Color(0xFF241B45)
private val Degrade = androidx.compose.ui.graphics.Brush.horizontalGradient(listOf(Color(0xFF7C3AED), Fucsia))
private val Esquema = darkColorScheme(
    primary = Azul, onPrimary = Color.White, secondary = Fucsia, tertiary = Ambar,
    background = Fondo, surface = Fondo, onSurface = Color(0xFFF4F0FF), onBackground = Color(0xFFF4F0FF),
    surfaceVariant = Panel2, onSurfaceVariant = Color(0xFFB8AED6), outline = Color(0xFF3D3170), outlineVariant = Color(0xFF2C2354),
    surfaceContainer = Panel, surfaceContainerHigh = Panel2, surfaceContainerHighest = Panel2,
    secondaryContainer = Color(0xFF3B1E6E), onSecondaryContainer = Color.White, error = Rojo,
)

@Composable
fun CashlessApp(m: AppModel) {
    MaterialTheme(colorScheme = Esquema) {
        Surface(Modifier.fillMaxSize()) {
            when (m.pantalla.value) {
                Pantalla.Cargando -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
                Pantalla.Servidor -> PantallaServidor(m)
                Pantalla.Ingreso -> PantallaIngreso(m)
                Pantalla.Evento -> PantallaEvento(m)
                Pantalla.Inicio -> PantallaInicio(m)
            }
            m.aviso.value?.let { txt ->
                AlertDialog(onDismissRequest = { m.aviso.value = null }, text = { Text(txt) },
                    confirmButton = { TextButton(onClick = { m.aviso.value = null }) { Text("Entendido") } })
            }
            m.serie.value?.let { if (m.espera.value == null) SerieChips(m, it) }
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
        Text(t, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Black)
        if (d != null) Text(d, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun BotonGrande(t: String, enabled: Boolean = true, onClick: () -> Unit) {
    // Botón principal con degradé violeta → fucsia.
    Button(onClick = onClick, enabled = enabled, contentPadding = PaddingValues(),
        colors = ButtonDefaults.buttonColors(containerColor = Color.Transparent, disabledContainerColor = Panel2),
        shape = RoundedCornerShape(18.dp), modifier = Modifier.fillMaxWidth().height(60.dp)) {
        Box(Modifier.fillMaxSize().then(if (enabled) Modifier.background(Degrade) else Modifier), Alignment.Center) {
            Text(t, fontSize = 18.sp, fontWeight = FontWeight.Bold, color = if (enabled) Color.White else Color(0xFF7D73A0))
        }
    }
}

@Composable
fun Campo(label: String, v: String, onChange: (String) -> Unit, tipo: KeyboardType = KeyboardType.Text, oculto: Boolean = false) {
    // Clave o PIN: el ojo permite verla para revisar lo escrito.
    var ver by remember { mutableStateOf(false) }
    OutlinedTextField(v, onChange, label = { Text(label) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
        visualTransformation = if (oculto && !ver) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        trailingIcon = if (oculto) ({ IconButton(onClick = { ver = !ver }) {
            Icon(if (ver) Icons.Default.VisibilityOff else Icons.Default.Visibility, if (ver) "Ocultar" else "Mostrar") } }) else null,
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
        Box(Modifier.size(72.dp).background(Degrade, RoundedCornerShape(22.dp)), Alignment.Center) {
            Icon(Icons.Default.Nfc, null, tint = Ambar, modifier = Modifier.size(36.dp))
        }
        Titulo("Iniciar sesión", "Elige tu usuario.")
        if (m.usuarios.value.isEmpty()) Text("No hay usuarios activos de cobro, caja o supervisión.")
        m.usuarios.value.forEach { u ->
            val activo = sel?.id == u.id
            OutlinedCard(Modifier.fillMaxWidth().clickable { sel = u; clave = "" },
                colors = CardDefaults.outlinedCardColors(containerColor = if (activo) Azul.copy(alpha = .22f) else Panel)) {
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

// ---------- evento ----------
// Todo lo que se hace queda en el evento elegido (sus manillas, puntos y reportes).
@Composable
fun PantallaEvento(m: AppModel) {
    val e = m.estado.value
    val lista = e?.eventos ?: emptyList()
    Pagina {
        Spacer(Modifier.height(16.dp))
        Titulo("Elige el evento", "${m.yo.value?.nombre ?: ""}: todo lo que hagas quedará en este evento.")
        if (lista.isEmpty()) Text("No tienes eventos asignados. Pide a un administrador que te asigne a uno.")
        lista.forEach { ev ->
            val actual = e?.evento?.id == ev.id
            OutlinedCard(Modifier.fillMaxWidth().clickable(enabled = !m.ocupado.value) { m.elegirEvento(ev) },
                colors = CardDefaults.outlinedCardColors(containerColor = if (actual) Azul.copy(alpha = .22f) else Panel)) {
                Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Default.Event, null); Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text(ev.nombre, fontWeight = FontWeight.SemiBold)
                        Text(listOf(ev.lugar, ev.moneda).filter { it.isNotBlank() }.joinToString(" · "), fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Text(if (ev.cerrado) "Cerrado" else "Abierto", color = if (ev.cerrado) Rojo else Verde, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
        if (e?.evento != null) TextButton(onClick = { m.pantalla.value = Pantalla.Inicio }) { Text("Volver") }
        TextButton(onClick = { m.salir() }) { Text("Cerrar sesión") }
    }
}

// ---------- inicio ----------
@Composable
fun PantallaInicio(m: AppModel) {
    val yo = m.yo.value ?: return
    val secciones = buildList {
        if (yo.rol in Roles.manillas) add(Seccion.Ingreso)
        if (yo.rol in Roles.recargar) add(Seccion.Recarga)
        if (yo.rol in Roles.cobrar) add(Seccion.Cobro)
    }
    Scaffold(
        topBar = {
            Row(Modifier.fillMaxWidth().background(Degrade).statusBarsPadding().padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                val ev = m.estado.value?.evento
                // Tocar el nombre del evento permite cambiar de evento.
                Column(Modifier.weight(1f).clickable { m.cambiarEvento() }) {
                    Text(ev?.nombre ?: (m.estado.value?.negocio ?: "Cashless"), color = Color.White, fontWeight = FontWeight.Bold)
                    Text("${yo.nombre}${if (ev?.cerrado == true) " · evento cerrado" else ""} · cambiar evento", color = Color.White.copy(alpha = .8f), fontSize = 12.sp)
                }
                IconButton(onClick = { m.refrescar() }) { Icon(Icons.Default.Refresh, "Actualizar", tint = Color.White) }
                IconButton(onClick = { m.salir() }) { Icon(Icons.Default.Logout, "Salir", tint = Color.White) }
            }
        },
        bottomBar = {
            if (secciones.size > 1) NavigationBar(containerColor = Panel) {
                secciones.forEach { s ->
                    NavigationBarItem(selected = m.seccion.value == s, onClick = { m.seccion.value = s },
                        icon = { Icon(when (s) { Seccion.Cobro -> Icons.Default.PointOfSale; Seccion.Recarga -> Icons.Default.AccountBalanceWallet; Seccion.Ingreso -> Icons.Default.QrCodeScanner }, null) },
                        label = { Text(s.etiqueta, fontWeight = FontWeight.SemiBold) },
                        colors = NavigationBarItemDefaults.colors(indicatorColor = Azul.copy(alpha = .3f), selectedIconColor = Color.White, selectedTextColor = Color.White))
                }
            }
        },
    ) { pad ->
        Box(Modifier.padding(pad)) {
            Column {
                if (!m.hayNfc.value) Banda("Este teléfono no tiene NFC: no puede leer manillas.")
                else if (!m.nfcActivo.value) Banda("Activa el NFC en los ajustes del teléfono.")
                when (m.seccion.value) {
                    Seccion.Cobro -> PantallaCobro(m)
                    Seccion.Recarga -> PantallaRecarga(m)
                    Seccion.Ingreso -> PantallaManillas(m)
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
    val puntos = m.misPuntos("venta")
    var punto by remember(puntos) { mutableStateOf(puntos.firstOrNull()) }
    var carrito by remember { mutableStateOf(mapOf<Long, Int>()) }
    var libre by remember { mutableStateOf("") }
    val lista = e.productos.filter { it.punto == punto }
    val total = if (lista.isNotEmpty()) carrito.entries.sumOf { (id, c) -> (lista.find { it.id == id }?.precio ?: 0.0) * c } else libre.replace(',', '.').toDoubleOrNull() ?: 0.0
    Pagina {
        Titulo("Cobro")
        if (puntos.isEmpty()) { Text("No tienes puntos de venta abiertos. En el panel: Configuración → Puntos → Ajustes (tipo Venta, abierto y con tus operadores)."); return@Pagina }
        if (puntos.size > 1) Opciones(puntos, punto) { punto = it; carrito = emptyMap() } else Text("Punto: ${punto ?: ""}", fontWeight = FontWeight.SemiBold)
        if (lista.isEmpty()) {
            Campo("Monto (${e.moneda})", libre, { libre = it }, KeyboardType.Decimal)
        } else {
            lista.forEach { p ->
                val c = carrito[p.id] ?: 0
                val agotado = p.stock != null && c >= p.stock
                OutlinedCard(Modifier.fillMaxWidth(), shape = RoundedCornerShape(18.dp), colors = CardDefaults.outlinedCardColors(containerColor = Panel)) {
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
        Text("Total: ${dinero(e.moneda, total)}", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Black, color = Ambar)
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
    val puntos = m.misPuntos("recarga")
    var punto by remember(puntos) { mutableStateOf(puntos.firstOrNull()) }
    val v = monto.replace(',', '.').toDoubleOrNull() ?: 0.0
    Pagina {
        Titulo("Recarga")
        if (m.yo.value?.rol == "caja" && !e.turnoAbierto) Text("Abre tu turno de caja en el panel web antes de recargar.", color = Rojo)
        if (e.metodos.isEmpty()) { Text("No hay métodos de recarga. Créalos en el panel."); return@Pagina }
        Campo("Monto (${e.moneda})", monto, { monto = it }, KeyboardType.Decimal)
        Opciones(listOf(50, 100, 200, 500), null, { dinero(e.moneda, it.toDouble()).substringBefore(",") }) { monto = it.toString() }
        Text("Método", fontWeight = FontWeight.SemiBold)
        Opciones(e.metodos, metodo) { metodo = it }
        if (puntos.size > 1) { Text("Punto de recarga", fontWeight = FontWeight.SemiBold); Opciones(puntos, punto) { punto = it } }
        else if (punto != null) Text("Punto: $punto", fontWeight = FontWeight.SemiBold)
        BotonGrande("Recargar ${if (v > 0) dinero(e.moneda, v) else ""}", v > 0 && metodo != null) { m.recargar(v, metodo!!, punto); monto = "" }
    }
}

// ---------- manillas ----------
@Composable
fun PantallaManillas(m: AppModel) {
    var cod by remember { mutableStateOf("") }
    var perdida by remember { mutableStateOf("") }
    var desde by remember { mutableStateOf("1") }
    var entrada by remember { mutableStateOf("") }
    var activando by remember { mutableStateOf<Manilla?>(null) }
    Pagina {
        Titulo("Ingreso", "Entradas, manillas y chips")
        BotonGrande("Leer manilla") { m.abrirFicha() }
        m.manilla.value?.let { f -> FichaManilla(m, f) { activando = f } }
        if (m.estado.value?.evento?.ipass == true) {
            HorizontalDivider()
            Text("Canjear entrada", fontWeight = FontWeight.SemiBold)
            Text("QR de la entrada → acerca la manilla.", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            BotonGrande("Escanear entrada") { m.escanear?.invoke { m.canjear(it) } }
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(entrada, { entrada = it.trim() }, label = { Text("Código de la entrada") }, singleLine = true, modifier = Modifier.weight(1f))
                TextButton(enabled = entrada.isNotBlank(), onClick = { m.canjear(entrada); entrada = "" }) { Text("Canjear") }
            }
        }
        HorizontalDivider()
        Text("Registrar chips", fontWeight = FontWeight.SemiBold)
        Text("Acerca los chips uno tras otro: #1, #2, #3…", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Campo("Desde #", desde, { desde = it.filter(Char::isDigit) }, KeyboardType.Number)
        BotonGrande(if (m.ocupado.value) "Preparando…" else "Empezar", (desde.toLongOrNull() ?: 0) >= 1 && !m.ocupado.value) { m.empezarSerie(desde.toLong()) }
        HorizontalDivider()
        Text("Manilla perdida", fontWeight = FontWeight.SemiBold)
        Text("Bloquéala y pasa su saldo a una nueva.", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Campo("Código", perdida, { perdida = it.filter(Char::isLetterOrDigit) }, KeyboardType.Number)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { m.bloquear(perdida, "Perdida"); }, enabled = perdida.isNotBlank() && !m.ocupado.value, modifier = Modifier.weight(1f)) { Text("Bloquear") }
            Button(onClick = { m.reponer(perdida); perdida = "" }, enabled = perdida.isNotBlank(), modifier = Modifier.weight(1f)) { Text("Reponer") }
        }
        HorizontalDivider()
        Text("Vincular chip", fontWeight = FontWeight.SemiBold)
        Text("Código de la manilla → acerca su chip.", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Campo("Código", cod, { cod = it.filter(Char::isLetterOrDigit) }, KeyboardType.Number)
        BotonGrande("Vincular chip", cod.isNotBlank()) { m.vincular(cod); cod = "" }
    }
    activando?.let { f -> ActivarManilla(m, f) { activando = null } }
}

// Ficha de la manilla leída: datos y acciones según su estado.
@Composable
fun FichaManilla(m: AppModel, f: Manilla, onActivar: () -> Unit) {
    OutlinedCard(Modifier.fillMaxWidth(), shape = RoundedCornerShape(18.dp), colors = CardDefaults.outlinedCardColors(containerColor = Panel)) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Manilla #${f.cod}", fontWeight = FontWeight.Bold, fontSize = 18.sp, modifier = Modifier.weight(1f))
                Text(f.est, color = when (f.est) { "Activa" -> Verde; "Bloqueada" -> Rojo; else -> MaterialTheme.colorScheme.onSurfaceVariant }, fontWeight = FontWeight.SemiBold)
            }
            if (f.est != "Disponible") {
                Text(dinero(f.moneda, f.saldo), style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.Black, color = Ambar)
                if (f.cortesia > 0) Text("Incluye ${dinero(f.moneda, f.cortesia)} de crédito incluido", fontSize = 13.sp)
            }
            Dato("Titular", f.cli)
            Dato("Documento", f.doc)
            Dato("Teléfono", f.tel)
            Dato("Tipo de cliente", f.tipo)
            Dato("Entrada iPass", f.entrada)
            Dato("Chip", f.chip)
            if (f.movs.isNotEmpty()) {
                HorizontalDivider()
                Text("Últimos movimientos", fontWeight = FontWeight.SemiBold)
                val hora = java.text.SimpleDateFormat("dd/MM HH:mm", java.util.Locale("es"))
                f.movs.take(8).forEach { mv ->
                    Row(Modifier.fillMaxWidth()) {
                        Column(Modifier.weight(1f)) {
                            Text(mv.tipo + (mv.punto.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""), fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            Text(hora.format(java.util.Date(mv.t)) + (mv.op.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Text((if (mv.monto > 0) "+" else "") + dinero(f.moneda, mv.monto), fontWeight = FontWeight.SemiBold,
                            color = if (mv.monto >= 0) Verde else MaterialTheme.colorScheme.onSurface)
                    }
                }
            }
            when (f.est) {
                "Disponible" -> Button(onClick = onActivar, modifier = Modifier.fillMaxWidth()) { Text("Activar") }
                "Activa" -> OutlinedButton(onClick = { m.bloquear(f.cod) }, enabled = !m.ocupado.value, modifier = Modifier.fillMaxWidth()) { Text("Bloquear") }
                "Bloqueada" -> Button(onClick = { m.desbloquear(f.cod) }, enabled = !m.ocupado.value, modifier = Modifier.fillMaxWidth()) { Text("Desbloquear") }
                else -> Text("Manilla cerrada.", fontSize = 13.sp)
            }
        }
    }
}

// Formulario para activar una manilla disponible: titular (opcional) y tipo de cliente.
@Composable
fun ActivarManilla(m: AppModel, f: Manilla, onCerrar: () -> Unit) {
    var cli by remember { mutableStateOf("") }
    var doc by remember { mutableStateOf("") }
    var tel by remember { mutableStateOf("") }
    val tipos = m.estado.value?.tipos ?: emptyList()
    var tipo by remember { mutableStateOf(tipos.firstOrNull()) }
    AlertDialog(
        onDismissRequest = onCerrar,
        title = { Text("Activar manilla #${f.cod}") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Campo("Nombre (opcional)", cli, { cli = it })
                Campo("Documento (opcional)", doc, { doc = it })
                Campo("Teléfono (opcional)", tel, { tel = it }, KeyboardType.Phone)
                if (tipos.isNotEmpty()) { Text("Tipo de cliente", fontWeight = FontWeight.SemiBold); Opciones(tipos, tipo) { tipo = it } }
            }
        },
        confirmButton = { TextButton(enabled = !m.ocupado.value, onClick = { m.activar(f.cod, cli.trim(), doc.trim(), tel.trim(), tipo); onCerrar() }) { Text("Activar") } },
        dismissButton = { TextButton(onClick = onCerrar) { Text("Cancelar") } },
    )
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
                if (m.leyendo.value) { CircularProgressIndicator(); Text("No la retires…", fontSize = 13.sp) }
                else {
                    Text("Atrás del teléfono", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (e.conCodigo) {
                        Spacer(Modifier.height(14.dp))
                        
                        OutlinedButton(onClick = { m.escanear?.invoke { m.alLeerCodigo(it) } }, modifier = Modifier.fillMaxWidth()) {
                            Icon(Icons.Default.QrCodeScanner, null); Spacer(Modifier.width(6.dp)); Text("Usar QR")
                        }
                        var cod by remember { mutableStateOf("") }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(cod, { cod = it.filter(Char::isLetterOrDigit) }, label = { Text("Código") }, singleLine = true,
                                modifier = Modifier.weight(1f), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                            TextButton(enabled = cod.isNotBlank(), onClick = { m.alLeerCodigo(cod) }) { Text("Usar") }
                        }
                    }
                }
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

// Registro de chips en serie: queda abierto mientras se acercan chips.
@Composable
fun SerieChips(m: AppModel, s: Serie) {
    var saltar by remember { mutableStateOf(false) }
    var n by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = {},
        icon = { Icon(Icons.Default.Nfc, null, Modifier.size(48.dp), tint = Azul) },
        title = { Text("Chip #${codDeNumero(s.siguiente)}", textAlign = TextAlign.Center) },
        text = {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (m.leyendo.value) { CircularProgressIndicator(); Text("No lo retires…", fontSize = 13.sp) }
                else Text("Atrás del teléfono", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                val listos = s.hechos.count { it.ok }
                if (listos > 0) Text("Registrados: $listos", fontWeight = FontWeight.SemiBold)
                s.hechos.take(4).forEach { r ->
                    Text("#${r.cod} · ${r.texto}", fontSize = 13.sp, color = if (r.ok) Verde else Rojo, textAlign = TextAlign.Center)
                }
                if (saltar) Row(verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(n, { n = it.filter(Char::isDigit) }, label = { Text("Ir a la manilla #") }, singleLine = true,
                        modifier = Modifier.weight(1f), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    TextButton(enabled = (n.toLongOrNull() ?: 0) >= 1, onClick = { m.saltarSerie(n.toLong()); saltar = false; n = "" }) { Text("Ir") }
                }
            }
        },
        confirmButton = { TextButton(enabled = !m.leyendo.value, onClick = { m.terminarSerie() }) { Text("Terminar") } },
        dismissButton = { if (!saltar) TextButton(enabled = !m.leyendo.value, onClick = { saltar = true }) { Text("Cambiar número") } },
    )
}

@Composable
fun Dato(etiqueta: String, valor: String) {
    if (valor.isBlank()) return
    Row(Modifier.fillMaxWidth()) {
        Text(etiqueta, Modifier.width(120.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.sp)
        Text(valor, fontWeight = FontWeight.Medium, fontSize = 14.sp)
    }
}
