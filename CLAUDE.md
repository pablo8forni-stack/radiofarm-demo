# RadioFarm

App de gestión de radiofarmacia (React + Firebase) para FUESMEN, Mendoza.

## Procesos operativos

Los procesos operativos reales del servicio (roles, asignación de N° de ficha,
identificación del paciente, suspensiones/anulaciones, protocolos de varios
días, lotes MIBG/Lutecio-177, sitio de inyección) están documentados en
[docs/PROCESOS_OPERATIVOS.md](docs/PROCESOS_OPERATIVOS.md). Son hechos de
negocio confirmados por Pablo, no hipótesis de diseño -- leerlos antes de
proponer cualquier cambio a flujos de carga/anulación/emisión de fichas.

## Reglas operativas (obligatorias)

- **Confirmaciones:** commit solo con la palabra `COMMIT`; deploy a staging solo con `DEPLOY STAGING`; push solo si Pablo lo pide explícitamente. Una orden por vez -- al terminar un paso, frenar y esperar la próxima palabra de Pablo, aunque el siguiente paso parezca obvio.
- **Entornos:** staging = `radiofarm-fuesmen-staging`; producción = `radiofarm-fuesmen`. Siempre `--project` explícito. Nada en producción sin OK explícito de Pablo. Producción corre con la bandera madre/hijo ENCENDIDA (`VITE_VIAL_MADRE_HIJO_HABILITADA=1`, persistida en `.env.production`, en uso real desde el 16/12) -- todo cambio debe seguir funcionando con la bandera encendida.
- **Firestore y datos sensibles:** antes de cambiar `firestore.rules` o tocar datos sensibles, mostrar el plan primero. Nunca `staging:reset` ni `test:staging` sin orden concreta de Pablo. Nunca leer datos reales de pacientes de producción ni cargar pacientes ficticios en producción.
- **Scripts que escriben o borran datos:** modo listar (solo lectura) por defecto; guard de `project_id`; respaldo previo; borrado solo con flags explícitos y orden de Pablo; nunca borrar por query ni por prefijo de id. Nunca crear claves ni cuentas de servicio nuevas.
- **Cuota Spark** (50k lecturas / 20k escrituras por día): avisar el impacto antes de sumar listeners u operaciones masivas; las operaciones masivas, después de las 05:00 hora Argentina.
- **Deploy manual de staging:** `VITE_VIAL_MADRE_HIJO_HABILITADA` y el build van en el MISMO comando (PowerShell no persiste `$env:` entre llamadas). Verificar la bandera en el bundle compilado (nunca por textos de pantalla), correr `npm run check:bundle`, y no usar el script `deploy:staging`.
- **Antes de proponer un commit:** tests + oxlint, informando el conteo exacto de tests antes→después.
- **Commits:** en español, con `git add` explícito por archivo, sin líneas Co-Authored. Nunca commitear `.firebase/hosting.ZGlzdA.cache` ni `firebase-export-*`.
- **Credenciales:** nunca imprimir `.env` ni el contenido de `serviceAccountKey.json` (solo su `project_id`, si hace falta).
- **Certeza:** no inventar datos, citas ni normas. Ante ambigüedad de una regla de negocio, preguntar. Si una corrección chica revela que una decisión anterior estaba mal planteada, frenar y confirmar con Pablo antes de seguir. Si algo no se pudo verificar, decirlo explícitamente.
- **Inmutabilidad:** un dato regulatorio o auditable es inmutable por defecto -- la corrección es por anulación + recarga, nunca edición directa. Validación doble: cliente para UX, reglas de Firestore como garantía real.
- **Salidas:** respuestas y salidas concisas -- conteos y `archivo:línea` en vez de volcados largos.
