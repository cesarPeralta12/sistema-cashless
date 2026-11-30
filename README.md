# Sistema Cashless

Prototipo de un sistema cashless independiente con manillas NFC. Empieza vacío y se configura desde la pantalla.

Módulos: Inicio (resumen y control de caja), Manillas (registrar, activar, bloquear, reponer, liberar), Recargas, Cobro (app de punto de consumo), Cierre de cuenta, Reportes y Configuración (puntos de consumo, usuarios y perfiles, tipos de cliente, métodos de recarga, moneda, política de saldo).

- `index.html`: prototipo estático. Los datos se guardan solo en el navegador (localStorage); no hay servidor ni lectura NFC real.
- Despliegue: Coolify, build pack Static (nginx), dominio https://cashless.proshop.lat

Cuando empiece el desarrollo real, mover el prototipo a `/prototipo`.
