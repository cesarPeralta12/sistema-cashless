# Servidor en el local del evento

Una laptop hace de servidor y los celulares se conectan a ella por el Wi-Fi del local. Todo funciona en línea entre
ellos aunque el local no tenga internet: activar manillas, recargar, cobrar, bloquear y ver los reportes.
Si un celular pierde también ese Wi-Fi, sigue cobrando con el chip y sube todo al volver.

## Qué hace falta
- Una laptop con Windows y Node.js 20 o superior, siempre enchufada (mejor con un UPS).
- Un router Wi-Fi propio para el evento, con clave, solo para los celulares del equipo.
- Internet **una vez** para instalar. Después ya no.

## Preparación (con internet, días antes)
1. Copia el proyecto a la laptop y abre `local/INICIAR.bat`. La primera vez instala lo necesario.
2. Escribe la contraseña del Administrador.
3. Si Windows pregunta por el firewall, permite el acceso en **redes privadas**. El Wi-Fi del evento debe estar marcado como red privada.
4. En el router, reserva una IP fija para la laptop: si cambia la IP, los celulares no la encuentran.
5. Crea el evento en esa laptop: puntos, productos, tipos, operadores y el Excel de manillas.
6. En cada celular, en la pantalla de ingreso, cambia el **Servidor** por la dirección que muestra la ventana (por ejemplo `http://192.168.0.10:3000`) y entra una vez con cada operador.

## Durante el evento
- No cierres la ventana negra ni suspendas la laptop (desactiva la suspensión en Windows).
- Haz una copia cada cierto tiempo: Configuración → Respaldo, y guárdala en un USB.

## Al terminar
1. Espera a que ningún celular muestre «por subir».
2. Revisa **Sin internet** en el panel: no debe quedar nada pendiente ni manillas con saldo negativo.
3. Descarga el Excel completo y el respaldo.
4. Recién ahí devuelve saldos y cierra el evento.

## Límites
- El servidor local y el de internet son independientes: el evento se crea y se termina en uno solo. No se copian datos entre ellos.
- El canje de entradas de iPass necesita internet en la laptop. Sin internet, carga las entradas por Excel.
- La consulta de saldo por QR solo funciona para clientes conectados a ese mismo Wi-Fi.
- Si la laptop se rompe, se pierde lo que no esté en una copia. Lleva otra laptop preparada.
