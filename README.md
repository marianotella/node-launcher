# ⬡ Node Launcher

App de escritorio para gestionar y levantar proyectos Node.js locales. Construida con Electron.

![Electron](https://img.shields.io/badge/Electron-28-blue) ![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey)

---

## ¿Qué hace?

Escanea una carpeta raíz en busca de proyectos Node.js y te permite:

- Ver todos tus proyectos en una grilla con su package manager, rama de git y scripts disponibles
- Seleccionar uno o varios proyectos y levantarlos con un solo click ("Run Dev")
- Ver los logs de cada proceso en tiempo real dentro de la misma app, con tabs por proyecto
- Cambiar de rama de git sin salir de la app
- Copiar, limpiar o parar los procesos desde el panel de logs
- Abrir el proyecto en terminal o en Finder/explorador de archivos

---

## Instalación y uso en desarrollo

### Requisitos

- Node.js (cualquier versión moderna, la app usa la del sistema para el proceso Electron)
- npm

### Primeros pasos

```bash
cd /ruta/a/launcher
npm install
npm start
```

> **Nota:** usar `npm install`, no `pnpm`. El binario de Electron no se descarga correctamente con pnpm.

### Atajos de teclado

| Atajo | Acción |
|-------|--------|
| `Cmd/Ctrl + Option + I` | Abrir DevTools |

---

## Build y distribución

### Generar `.app` / `.dmg` (macOS)

```bash
npm run build   # genera .app en dist/mac/ (más rápido, sin DMG)
npm run dist    # genera .dmg instalable en dist/
```

Luego de `npm run dist`, abrís el `.dmg` y arrastrás la app a `/Applications`.

O bien instalás directamente desde el `.app`:

```bash
cp -r "dist/mac/Node Launcher.app" /Applications/
```

### Generar `.AppImage` / `.deb` (Linux)

Agregar la sección `linux` al `package.json` antes de buildear:

```json
"linux": {
  "category": "Development",
  "target": ["AppImage", "deb"]
}
```

Luego correr `npm run dist`.

---

## Consideraciones por plataforma

### macOS

- El titlebar usa el estilo nativo macOS (`hiddenInset` con efecto vibrancy).
- La función **"Abrir en terminal"** usa **Terminal.app**. No requiere iTerm2.
- Se detecta automáticamente el shell del usuario (`$SHELL`, típicamente zsh o bash).
- Para que `nvm` funcione correctamente al levantar proyectos, el proceso sourcea explícitamente `~/.nvm/nvm.sh` antes de correr cada comando. Esto resuelve el problema donde el proceso hijo usaba la versión de Node del sistema en lugar de la especificada en `.nvmrc`.

### Linux

- El titlebar usa la barra de ventana estándar del sistema operativo.
- Para **"Abrir en terminal"**, la app detecta automáticamente el emulador disponible en este orden: `gnome-terminal`, `konsole`, `xfce4-terminal`, `tilix`, `kitty`, `alacritty`, `xterm`. Si ninguno está instalado, la función no estará disponible.
- **"Revelar en Finder"** usa `xdg-open` (equivalente en Linux).
- Para buildear, agregar la sección `linux` en `package.json` (ver arriba).

---

## Versiones de Node por proyecto (nvm / volta)

Cuando un proyecto tiene `.nvmrc` o `.node-version`, la app:

1. Sourcea `~/.nvm/nvm.sh` (y también la ruta de Homebrew en Apple Silicon: `/opt/homebrew/opt/nvm/nvm.sh`)
2. Corre `nvm use` para cambiar a la versión indicada
3. Luego ejecuta el script del proyecto

Si el proyecto usa **Volta**, también se inicializa automáticamente (`~/.volta/bin`).

**Si un servicio falla con errores de compatibilidad de Node** pero funciona en terminal, verificar que:
- El proyecto tenga `.nvmrc` con la versión correcta
- nvm esté instalado en `~/.nvm`
- La versión indicada en `.nvmrc` esté instalada (`nvm install` desde la carpeta del proyecto)

---

## Detección de package managers

La app detecta automáticamente el package manager de cada proyecto:

| Archivo presente | Package manager usado |
|---|---|
| `pnpm-lock.yaml` | pnpm |
| `yarn.lock` | yarn |
| `bun.lockb` | bun |
| ninguno | npm |

---

## Scripts detectados

La app busca los siguientes scripts en `package.json` (en orden de prioridad):

`dev` → `start:dev` → `start` → `serve` → `develop`

Si el proyecto tiene varios scripts relevantes, aparecen como badges clicables en la card para elegir cuál correr.

---

## Estructura del proyecto

```
launcher/
├── main.js          # Proceso principal Electron (IPC, spawn, git, filesystem)
├── preload.js       # Bridge seguro entre main y renderer (contextBridge)
├── package.json
├── renderer/
│   ├── index.html   # Layout de la UI
│   ├── renderer.js  # Lógica de la interfaz (cards, logs, branch picker)
│   └── styles.css   # Estilos + tooltips CSS + animaciones
└── assets/          # Iconos (opcional, para build)
```

---

## Troubleshooting

**El servicio falla con error de Node pero funciona en terminal**
→ Verificar que el proyecto tenga `.nvmrc` con la versión correcta y que esa versión esté instalada con nvm. La app intenta hacer `nvm use` automáticamente al detectar ese archivo.

**"Escanear" no encuentra proyectos**
→ Asegurarse de que la carpeta raíz configurada contiene proyectos con `package.json` y al menos uno de los scripts detectados (`dev`, `start:dev`, `start`, etc.).

**Error al instalar con pnpm**
→ Usar `npm install`. El binario de Electron no se descarga correctamente con pnpm.

**En Linux, "Abrir en terminal" no hace nada**
→ Instalar uno de los emuladores soportados: `gnome-terminal`, `konsole`, `xterm`, etc.

**La app no recuerda la carpeta raíz**
→ La configuración se guarda en el directorio de datos de la app (`app.getPath('userData')`). En macOS: `~/Library/Application Support/node-launcher/`. En Linux: `~/.config/node-launcher/`.
