# Guía de uso: armar y operar un evento cashless

Guía paso a paso para preparar un evento (por ejemplo, la prueba de Sucre) en https://cashless.proshop.lat.
La parte de la app y los chips NFC va en una guía aparte.

## 1. Antes del evento (administrador)

### 1.1 El evento
- **Evento de iPass**: si en iPass tiene marcado «Usa cashless», aparece solo en el menú **Eventos**
  (o con el botón **Sincronizar con iPass**). Nombre, lugar y fechas vienen de iPass.
- **Evento propio**: **Eventos → Nuevo evento**. Puedes copiar la configuración de otro evento.
- Elige el evento en el selector de arriba a la izquierda. Todo lo que hagas queda en ese evento.
- En **Eventos → Evento en uso** revisa: moneda, política de cierre de cuenta y vencimiento del saldo.

### 1.2 Puntos (Configuración → Puntos y productos)
Crea un punto por cada lugar del evento y en **Ajustes** elige su tipo:

| Tipo | Para qué |
|---|---|
| Venta | Barras, comida, tienda: cobran con la manilla |
| Recarga | Cajas donde se carga saldo |
| Devolución | Donde se devuelve el saldo al irse |
| Intercambio (canje) | Donde se cambia la entrada de iPass por la manilla |
| Control (consulta) | Solo consultar saldo y validar la manilla |

En **Ajustes** también: ubicación («Escenario norte»), abierto/cerrado y operadores del punto.
Si un operador tiene puntos asignados, **solo puede trabajar en esos**. Un punto cerrado no opera.

### 1.3 Productos y stock
- En cada punto de venta, carga productos con precio.
- **Stock**: cantidad disponible (vacío = sin control). **Avisar en**: el mínimo; al llegar ahí aparece la
  alerta en Inicio, en el punto de venta y en la auditoría.

### 1.4 Tipos de cliente (Configuración → Tipos y límites)
- General, VIP, Menor… Con tope de gasto diario, productos restringidos y **crédito incluido**.
- Si el evento es de iPass, los tipos de entrada aparecen solos (sello **iPass**) al recibir o sincronizar el
  evento: solo ponles tope, restricción o crédito. Al canjear, la manilla toma el tipo de su entrada y su crédito.

### 1.5 Métodos de recarga
Efectivo, QR, tarjeta… (Configuración → Métodos de recarga).

### 1.6 Operadores
- Uno por uno: **Configuración → Usuarios y permisos → Nuevo usuario**.
- Muchos a la vez: **Importar desde Excel** → descargar la plantilla → llenar (Nombre, Perfil, PIN, Documento,
  Teléfono, Equipo, Punto) → Vista previa → Crear. Si alguna fila tiene error, no se crea nada: se corrige y se
  vuelve a subir.
- Al crear, **descarga las credenciales**: los PIN generados no se vuelven a mostrar.
- Perfiles: Caja (recargas, manillas, devoluciones) y Punto de consumo (cobros) entran con PIN de 4 a 6 números;
  Supervisor y Contador, con contraseña.

### 1.7 Manillas
- **Manillas → Registrar manillas**: el rango de códigos (ej. desde 1, cantidad 500).
- Etiquetas con QR para imprimir (opcional): **Manillas → Etiquetas**.

## 2. Durante el evento

| Dónde | Qué se hace |
|---|---|
| Canje / entrada | **Manillas → Con entrada iPass**: leer QR de la entrada + número de manilla → Canjear. O **Sin entrada** para activar a mano (nombre y carnet opcionales). |
| Caja de recarga | **Recargas**: abrir turno → manilla, método, monto, punto de recarga. |
| Barras | **Cobro**: elegir productos o monto → manilla → cobrar. |
| Devolución | **Cierre de cuenta**: buscar la manilla → devolver saldo (solo lo recargado; el crédito incluido no se devuelve). |
| Manilla perdida | **Manillas** → bloquear → **Reponer** a una manilla nueva (pasa el saldo, el titular y la entrada). |
| Coordinación | **Monitor**: recargas, ventas, saldo, últimos 15 minutos, actividad por punto y operador. Se actualiza solo cada 10 s. |

Supervisor/administrador: anular cobros (con motivo), ajustar saldo, dar crédito.

## 3. Al terminar

1. Cada caja **cierra su turno** (Recargas → Cerrar turno) y rinde el efectivo.
2. **Reportes → Conciliación**: tiene que decir **«Todo cuadra»**. Si no, revisar las manillas de la lista.
3. **Reportes → Excel completo**: un archivo con Resumen, Movimientos, Medios de pago, Productos, Por punto,
   Por operador, Devoluciones y Conciliación.
4. **Reportes → Cierre de jornada** para imprimir.
5. **Eventos → Cerrar evento** cuando ya no haya más operaciones (aplica el vencimiento si está configurado).
6. **Configuración → General y datos → Descargar respaldo** y guardarlo.

## 4. Lista rápida para el día de la prueba

- [ ] Evento elegido arriba a la izquierda
- [ ] Puntos creados con su tipo, abiertos y con sus operadores
- [ ] Productos con precio (y stock si se controla)
- [ ] Tipos de cliente (mismos nombres que en iPass)
- [ ] Métodos de recarga
- [ ] Operadores creados y credenciales repartidas
- [ ] Manillas registradas
- [ ] Una recarga y un cobro de prueba, y luego anular el cobro
- [ ] Monitor abierto en una pantalla de coordinación
