# Cine Local

Elige un video de tu laptop y reprodúcelo en el navegador de tu televisor LG por tu red local. La laptop sirve el archivo original; el televisor reproduce únicamente ese video. Puedes seguir usando la laptop mientras lo ves.

## Primera vez en una laptop nueva

1. Descomprime la carpeta completa.
2. Abre **Instalar-requisitos.cmd**: instala Python y FFmpeg (una sola vez, necesita Internet).
3. Abre **Iniciar.cmd** y agrega tus películas.
4. Para crear subtítulos, abre **Instalar-subtitulos.cmd** (una sola vez, descarga varios GB).

## Empezar

1. Mantén todos los archivos de esta carpeta juntos. Conecta la laptop y el LG a la misma red Wi-Fi, o a la misma red mediante cable Ethernet. Evita la red de invitados, porque puede impedir que los dispositivos se comuniquen.
2. En la laptop, abre **Iniciar.cmd** con doble clic. Se abre el panel de Cine Local en tu navegador. El servidor se ejecuta en segundo plano y usa un puerto entre 8787 y 8797. Si ya estaba abierto, el iniciador vuelve a abrir el panel.
3. Copia la dirección de TV que aparece en el panel. En el LG, abre la aplicación **Navegador web** e introduce esa dirección completa, con `http://`, puerto y código. Su forma es `http://DIRECCION-DE-LA-LAPTOP:8787/tv/CODIGO`. Usa la dirección que muestra la aplicación: el código y el puerto pueden cambiar.
4. Activa la reproducción en la página del televisor con su control remoto. Este paso permite reproducir con sonido si el navegador exige una interacción inicial.
5. Desde el panel, elige uno o varios videos con el selector del navegador. Cine Local los copia a `.data/uploads` en la laptop para que sigan disponibles al reiniciar. No se suben a Internet. Esta opción necesita espacio libre para una copia local de cada video.
6. Usa los controles del panel o del televisor para reproducir, pausar o avanzar. Para cerrar el servidor, abre **Detener.cmd**. Cerrar la pestaña del panel no detiene el servidor.

La aplicación funciona en la red local; no necesita conexión a Internet para reproducir archivos locales. La laptop debe permanecer encendida, conectada a la red y sin suspenderse. Mientras el receptor reproduce, la aplicación evita la suspensión automática de Windows y permite que la pantalla de la laptop se apague. Cerrar su tapa puede suspenderla según tu configuración de Windows.

## Catálogo

- El panel muestra tus películas con portada, buscador, filtros por género, favoritas, **Seguir viendo** y **Sorpréndeme**. La portada se toma de un fotograma del video con FFmpeg, si está instalado.
- Haz clic en una película para editar su título, año, género, sinopsis o portada. Deja el cursor sobre ella para ver un avance sin sonido.
- También puedes arrastrar videos a la página para agregarlos. Si un archivo aparece como **Archivo incompleto**, espera a que termine de descargarse y agrégalo otra vez.
- **Discos** muestra el carrusel (React) y **Cuadrícula** muestra los afiches completos. El código está en `catalogo-react`; para cambiarlo: `npm install` y `npm run build` en esa carpeta. Para usar la app no hace falta.
- **Ver aquí** reproduce la película dentro de la aplicación, en la laptop, y guarda por dónde ibas. **Ver en la tele** la envía al televisor.
- Cada película empieza con la presentación del logo. Las imágenes están en `web/marca`.
- Para tenerla como aplicación con su propia ventana: en Chrome o Edge, menú → **Instalar Cine Local**. Cine Local debe estar iniciado para que funcione.
- En la tele, **Catálogo** permite elegir con las flechas y OK del control. Cualquier dispositivo con el enlace de la tele puede ver la lista y elegir una película.
- Los cuatro círculos de color cambian el panel y la tele a la vez.
- Portadas en `.data/posters/`; fichas y avance en `.data/library.json`.

## Calidad original y compatibilidad

Cine Local envía los bytes originales del archivo mediante HTTP, sin recodificar ni reducir resolución o tasa de bits. Las solicitudes por rangos permiten que el navegador avance dentro de archivos grandes sin descargar todo primero. [Cómo funcionan los rangos HTTP, MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Range_requests).

La reproducción final depende del modelo LG, su navegador, el formato del video y la velocidad de tu red. **MP4 con video H.264 y audio AAC** suele ser la opción más compatible. HEVC/H.265, MKV, DTS, HDR y otros formatos pueden funcionar en algunos modelos y fallar en otros. Un formato admitido por el reproductor nativo o USB del LG no garantiza que funcione en su navegador. Si el navegador no puede reproducir el sonido (Dolby, DTS) o el archivo es MKV, Cine Local prepara solo una segunda copia en `.data/play`: la imagen se copia sin recomprimir y únicamente el sonido se convierte a AAC de alta calidad. Tu archivo original no se toca. La imagen H.265 no se transforma. [Especificaciones de audio y video de LG webOS](https://webostv.developer.lge.com/develop/specifications/video-audio-260).

En el navegador LG, revisa **Configuración → Streaming adaptativo mediante JavaScript** (el nombre puede variar) y actívalo si está disponible. LG documenta que desactivarlo puede limitar los videos del navegador a 720p. [Guía oficial del navegador LG](https://kr.eguide.lgappstv.com/manual/w24_mr2/global/Contents/useful/webbrowser_k_u_b_e_a_t/enga/w24__useful__webbrowser_k_u_b_e_a_t__enga.html).

El tamaño de la interfaz del navegador y la resolución del video son distintos. Aunque la aplicación muestre las dimensiones detectadas del archivo, la resolución física final también depende del televisor. [Resoluciones de interfaz y reproducción, LG](https://webostv.developer.lge.com/develop/specifications/app-resolution).

Si se pausa para cargar, prueba Wi-Fi de 5 GHz cerca del router o Ethernet. Un video con una tasa de bits alta necesita una conexión local sostenida suficientemente rápida. La velocidad contratada de Internet no determina la velocidad entre tu laptop y el LG.

## Si el televisor no conecta

- Verifica que la dirección y el código coincidan con los que muestra el panel y que la laptop siga encendida.
- Usa la dirección de Wi-Fi o Ethernet de tu laptop. Una dirección de VPN como Tailscale puede no ser accesible desde el LG.
- En Windows, tu red de confianza debe tener perfil **Privado**. No cambies a Privado una red pública ajena.
- Si Windows bloquea la conexión, haz clic derecho en **Permitir-red-local.cmd → Ejecutar como administrador**. Es opcional y solo crea una regla entrante TCP para los puertos 8787–8797, en el perfil Privado y desde la subred local. No abre acceso en redes Públicas ni configura el router. Este archivo no se ejecuta automáticamente.
- Algunas redes de invitados y puntos de acceso aíslan los dispositivos. Cambia ambos equipos a la red principal.
- Si abre la página pero no empieza el video, pulsa reproducir en el televisor. Los navegadores pueden bloquear la reproducción automática con sonido. [Guía de reproducción automática, MDN](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay).

Para retirar manualmente la regla de firewall, abre PowerShell como administrador y ejecuta:

```powershell
Remove-NetFirewallRule -Name LG-Cine-Local-8787-8797
```

## Archivos y requisitos

- Windows con Python 3.10 o superior. Los iniciadores buscan primero `py -3`, después un Python instalado. No instalan paquetes ni requieren Tkinter para el servidor y la subida desde el navegador.
- `server.py` y `web/`: servidor y páginas de la aplicación.
- `.data/`: estado local, código de conexión y registros de diagnóstico. Se crea al iniciar. No compartas esta carpeta. Para compartir la aplicación, ejecuta `py -3 empaquetar.py`: crea `Descargas/Cine-Local.zip` sin tus películas ni tus datos.
- `.data/error.log`: errores de inicio o del servidor. `.data/server.log`: salida del servidor. Los iniciadores no imprimen el código de conexión en los registros.

El servidor permite acceso a los videos seleccionados a dispositivos que tengan el enlace de conexión. Comparte ese enlace solo dentro de tu red de confianza y detén Cine Local al terminar.

## Presentación

Cada película empieza con el logo, sin voces ni música. Mientras se ve, la película ya se está cargando; después el logo se disuelve y la imagen y el sonido entran juntos. **Saltar** (o OK en el control) la omite. En **Conectar tele** puedes escribir los nombres para un saludo; es opcional.

## Subtítulos automáticos en español

Si la película ya tiene subtítulos en español, **aparecen solos**:

- dentro del archivo (MKV o MP4 con una pista en español);
- en un archivo con el mismo nombre: `Peli.mp4` y `Peli.srt` (o `Peli.es.srt`). Súbelos juntos, o usa **Cargar archivo .SRT**.

**Guardar película con subtítulos** crea en `Descargas/Cine Local` una copia con los subtítulos dentro, sin comprimir. Al abrirla en otro Cine Local, los subtítulos salen automáticamente.

Si no tiene, puedes crearlos: en cada video, pulsa **Subtítulos**. Elige el **idioma del audio** (o detección automática) y **Generar subtítulos**. El resultado siempre está en español: el diálogo se reconoce primero y se traduce cuando el audio está en otro idioma. Cuando termine, puedes mostrarlos u ocultarlos en la TV y descargar el archivo SRT.

La primera preparación descarga modelos y dependencias de varios GB. Usa **Preparar motor** en la web o abre **Instalar-subtitulos.cmd**. Esta función necesita Python 3.11 de 64 bits, además del Python del servidor. Las siguientes generaciones con el modelo ya instalado funcionan sin Internet. El modo Más rápida descarga su modelo adicional solo la primera vez que lo eliges.

**Alta precisión** usa Whisper large-v3-turbo; **Más rápida** usa Whisper small y trabaja más rápido con menor precisión. El reconocimiento se ejecuta en el procesador de la laptop y puede tardar bastante en películas largas. El progreso se muestra en la web y puedes cancelar. Puedes seguir reproduciendo mientras se generan, pero los subtítulos se muestran cuando el proceso termina.

Los silencios se filtran, los subtítulos se sincronizan con el audio y se dividen en líneas legibles. Música, voces superpuestas, nombres propios y audio poco claro pueden causar errores: la transcripción y traducción automáticas no garantizan precisión perfecta. Elegir el idioma del audio ayuda cuando la detección automática se equivoca.

El video original no se modifica ni se comprime. Los modelos se descargan de sus repositorios; **el audio del video se procesa localmente y no se sube a Internet**. Los resultados se guardan en `.data/subtitles/` y se reutilizan para ese archivo.

Motores: [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [Whisper](https://github.com/openai/whisper) y [NLLB de Meta AI](https://huggingface.co/facebook/nllb-200-distilled-600M). El modelo NLLB usa licencia CC-BY-NC-4.0, para uso no comercial. Se incluyen las referencias y revisiones de modelo en el código y los marcadores locales de instalación.

## Abrir Cine Local desde Inicio o Favoritos del LG

Abre una vez el enlace completo de la TV. En la página tienes **Guardar acceso**, con instrucciones para tu navegador:

1. Abre el menú o la estrella del navegador del LG y elige **Añadir acceso directo a Inicio**, si aparece.
2. Si no ofrece esa opción, guarda la página en **Marcadores/Favoritos** con el nombre «Cine Local».
3. Si tu navegador ofrece restaurar la sesión anterior o abrir los marcadores al iniciarse, puedes activar esa opción desde su configuración.

El acceso se guarda desde el menú del televisor. Una página web no puede modificar por sí sola el Inicio del LG. [Guía oficial LG 2025: navegador y acceso directo a Inicio](https://kr.eguide.lgappstv.com/manual/w25/w25_us23/enga.html).

El código del enlace se mantiene entre inicios. La laptop debe estar encendida y Cine Local debe estar ejecutándose. Si el router cambia la dirección IP de la laptop, actualiza el favorito con el nuevo enlace. Para conservar siempre la dirección, puedes reservar la IP de la laptop en la configuración DHCP de tu router.

La aplicación se puede verificar en la laptop. **Aún no se ha probado en un televisor LG físico**, por lo que la compatibilidad concreta del navegador de tu modelo requiere esa prueba.
