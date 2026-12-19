import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { OrbitControls, useGLTF, useProgress } from '@react-three/drei'
import { Bloom, EffectComposer } from '@react-three/postprocessing'
import { Box3, Group, MathUtils, Mesh, MeshStandardMaterial, Object3D, PerspectiveCamera, Vector3 } from 'three'
import './App.css'

// BASE_URL respeita o `base` do Vite ('/Website/' em produção)
const HERO_MODEL_URL = `${import.meta.env.BASE_URL}Chess.glb`
// Modelo da seção Produto: tabuleiro dentro da caixa, com tampas deslizantes
const PRODUCT_MODEL_URL = `${import.meta.env.BASE_URL}Slider.glb`

// Quanto cada tampa desliza, como múltiplo da própria largura
// Folga entre cada tampa aberta e a caixa, como fração da largura da caixa
const SLIDE_GAP = 0.03
// Quanto a superfície, o suporte de ímãs e as peças sobem, como fração do tamanho do modelo
const LIFT_FACTOR = 0.65
// Quanto as bases descem (também fração do tamanho do modelo): a 2 desce mais que a 1
const BASE_DROP = { Base1: 0.5, Base2: 0.27 }
// Inclinação das PCBs (juntas) quando o modelo abre: a borda de trás sobe, virando para quem olha
// Quanto as PCBs sobem (fração do tamanho do modelo)
const PCB_LIFT = 0.18
const PCB_TILT = (20 * Math.PI) / 180

const CAMERA_POSITION: [number, number, number] = [3.4, 3.3, 5.2]
const FOV = 45
const FIXED_CAMERA_POSITION: [number, number, number] = [0, 3.5, 6]
const CAMERA_DISTANCE = Math.hypot(...CAMERA_POSITION)

// Fração da largura da tela que o tabuleiro deve ocupar (telas largas / estreitas)
const BOARD_WIDTH_WIDE = 0.48
const BOARD_WIDTH_NARROW = 0.72

// Quanto o modelo é empurrado para a direita (fração da largura da tela)
const SHIFT_RIGHT = 0.14

// Quanto o modelo é empurrado para cima (fração da altura da área 3D)
const SHIFT_UP = 0.15

function shiftView(camera: PerspectiveCamera, width: number, height: number, shift: number) {
  camera.setViewOffset(width, height, -width * shift, height * SHIFT_UP, width, height)
}

// Desloca a imagem para a direita sem mexer na órbita da câmera,
// deixando o texto livre na esquerda (só em telas largas)
function ShiftView({ enabled }: { enabled: boolean }) {
  const camera = useThree((s) => s.camera)
  const size = useThree((s) => s.size)
  useEffect(() => {
    const cam = camera as PerspectiveCamera
    // Sem deslocamento (modelo centralizado): limpa também o empurrão para cima
    if (!enabled) cam.clearViewOffset()
    else shiftView(cam, size.width, size.height, size.width > 800 ? SHIFT_RIGHT : 0)
    cam.updateProjectionMatrix()
  }, [camera, size, enabled])
  return null
}

// Nomes dos materiais do Blender que devem brilhar
const GLOW_MATERIALS = ['Glow', 'GlowGreen']

// A cor base vira cor emissiva (o .glb não trouxe emissão do Blender)
function makeEmissive(materials: MeshStandardMaterial[]) {
  for (const mat of materials) {
    mat.emissive = mat.color.clone()
    mat.toneMapped = false // mantém a cor viva para o Bloom pegar
  }
}

function setIntensity(materials: MeshStandardMaterial[], value: number) {
  for (const mat of materials) mat.emissiveIntensity = value
}

function Model({ url, slide }: { url: string; slide: boolean }) {
  const { scene } = useGLTF(url)

  // Encontra os materiais que brilham e faz a cor base virar cor emissiva
  const glowMaterials = useMemo(() => {
    const found: MeshStandardMaterial[] = []
    scene.traverse((obj) => {
      const mesh = obj as Mesh
      if (!mesh.isMesh) return
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const mat of mats as MeshStandardMaterial[]) {
        if (GLOW_MATERIALS.includes(mat.name) && !found.includes(mat)) found.push(mat)
      }
    })
    return found
  }, [scene])

  useEffect(() => makeEmissive(glowMaterials), [glowMaterials])

  // Tampas deslizantes: a secundária sai para a esquerda, a principal para a direita.
  // A superfície, o suporte de ímãs e as peças sobem.
  const rig = useMemo(() => {
    if (!slide) return { sliders: [], lifters: [], pcb: null, pcbDy: 0 }
    const closedSize = new Box3().setFromObject(scene).getSize(new Vector3())
    const lift = Math.max(closedSize.x, closedSize.y, closedSize.z) * LIFT_FACTOR
    const find = (prefix: string) => scene.children.find((o) => o.name.startsWith(prefix))
    // As tampas param coladas nas laterais da caixa (com uma folga pequena), dos dois lados igual
    const caseBox = new Box3()
    for (const n of Object.keys(BASE_DROP)) {
      const b = find(n)
      if (b) caseBox.union(new Box3().setFromObject(b))
    }
    const gap = (caseBox.max.x - caseBox.min.x) * SLIDE_GAP
    const size = lift / LIFT_FACTOR
    // Cada tampa desce junto com a base do mesmo número: Secundária com a Base 2, Principal com a Base 1
    const make = (obj: Object3D | undefined, dir: number, base: keyof typeof BASE_DROP) => {
      if (!obj) return null
      const box = new Box3().setFromObject(obj)
      const travel = dir < 0 ? caseBox.min.x - gap - box.max.x : caseBox.max.x + gap - box.min.x
      return { obj, baseX: obj.position.x, travel, baseY: obj.position.y, dy: -BASE_DROP[base] * size }
    }
    const sliders = [make(find('TampaSliderSecund'), -1, 'Base2'), make(find('TampaSliderPrincipal'), 1, 'Base1')].filter(
      (x): x is NonNullable<typeof x> => x !== null,
    )
    // A Tampa Principal termina na mesma altura da Secundária
    const [sec, pri] = sliders
    if (sec && pri) pri.dy = sec.baseY + sec.dy - pri.baseY
    const lifters = [
      ...scene.children
        .filter((o) => /^(SuporteImas|Superficie|obj_)/.test(o.name))
        .map((obj) => ({ obj, baseY: obj.position.y, dy: lift })),
      ...(Object.entries(BASE_DROP) as [string, number][]).flatMap(([name, f]) => {
        const obj = scene.children.find((o) => o.name === name)
        return obj ? [{ obj, baseY: obj.position.y, dy: -f * size }] : []
      }),
    ]
    // As PCBs giram juntas: entram num pivô posto no centro delas
    let pcb = scene.getObjectByName('pcbPivot') ?? null
    if (!pcb) {
      const parts = scene.children.filter((o) => o.name.startsWith('PCB'))
      if (parts.length) {
        const pcbBox = new Box3()
        for (const p of parts) pcbBox.union(new Box3().setFromObject(p))
        pcb = new Group()
        pcb.name = 'pcbPivot'
        pcb.userData.baseY = pcbBox.getCenter(new Vector3()).y
        pcb.position.copy(pcbBox.getCenter(new Vector3()))
        scene.add(pcb)
        pcb.updateMatrixWorld(true)
        for (const p of parts) pcb.attach(p)
      }
    }
    const pcbDy = PCB_LIFT * (lift / LIFT_FACTOR)
    return { sliders, lifters, pcb, pcbDy }
  }, [scene, slide])

  // Abre quando o mouse entra no canvas e fecha quando sai
  const gl = useThree((s) => s.gl)
  const open = useRef(false)
  const amount = useRef(0)
  useEffect(() => {
    const el = gl.domElement
    const enter = () => (open.current = true)
    const leave = () => (open.current = false)
    el.addEventListener('pointerenter', enter)
    el.addEventListener('pointerleave', leave)
    return () => {
      el.removeEventListener('pointerenter', enter)
      el.removeEventListener('pointerleave', leave)
    }
  }, [gl])

  useFrame(({ clock }, delta) => {
    // Pulsa a intensidade do brilho
    setIntensity(glowMaterials, 2 + 0.6 * Math.sin(clock.elapsedTime * 3))
    // Suaviza a abertura/fechamento das tampas
    amount.current = MathUtils.damp(amount.current, open.current ? 1 : 0, 4, delta)
    for (const sl of rig.sliders) {
      sl.obj.position.x = sl.baseX + sl.travel * amount.current
      sl.obj.position.y = sl.baseY + sl.dy * amount.current
    }
    for (const l of rig.lifters) l.obj.position.y = l.baseY + l.dy * amount.current
    if (rig.pcb) {
      rig.pcb.rotation.x = PCB_TILT * amount.current
      rig.pcb.position.y = rig.pcb.userData.baseY + rig.pcbDy * amount.current
    }
  })

  // Maior dimensão e centro do modelo original
  const { maxDim, size: openSize, center } = useMemo(() => {
    const closed = new Box3().setFromObject(scene)
    const box = closed.clone()
    if (slide) {
      // Mede também o modelo aberto, para ele caber na tela quando as peças se afastam
      for (const sl of rig.sliders) {
        sl.obj.position.x = sl.baseX + sl.travel
        sl.obj.position.y = sl.baseY + sl.dy
      }
      for (const l of rig.lifters) l.obj.position.y = l.baseY + l.dy
      if (rig.pcb) {
        rig.pcb.rotation.x = PCB_TILT
        rig.pcb.position.y = rig.pcb.userData.baseY + rig.pcbDy
      }
      box.union(new Box3().setFromObject(scene))
      for (const sl of rig.sliders) {
        sl.obj.position.x = sl.baseX
        sl.obj.position.y = sl.baseY
      }
      for (const l of rig.lifters) l.obj.position.y = l.baseY
      if (rig.pcb) {
        rig.pcb.rotation.x = 0
        rig.pcb.position.y = rig.pcb.userData.baseY
      }
    }
    const size = box.getSize(new Vector3())
    const center = box.getCenter(new Vector3())
    // Centro horizontal do modelo fechado (a caixa) e do conjunto aberto
    const closedX = closed.getCenter(new Vector3()).x
    const openX = center.x
    center.x = closedX
    const closedY = closed.getCenter(new Vector3()).y
    return { maxDim: Math.max(size.x, size.y, size.z), size, center, closedX, openX, closedY }
  }, [scene, slide, rig])

  // Tamanho do tabuleiro calculado pela LARGURA da tela, para ocupar
  // a fração desejada em qualquer proporção de janela
  const { width, height } = useThree((s) => s.size)
  const visibleHeight = 2 * CAMERA_DISTANCE * Math.tan((FOV / 2) * (Math.PI / 180))
  const visibleWidth = visibleHeight * (width / height)
  const wide = width > 800
  const targetSize = Math.min(
    (slide ? 1.6 : 1) * (wide ? BOARD_WIDTH_WIDE : BOARD_WIDTH_NARROW) * visibleWidth, // com tampas, sobra espaço para elas abrirem
    (slide ? 2 : 1.04) * visibleHeight, // não deixa estourar a altura em telas muito largas
  )
  // Com tampas, a câmera é fixa: encaixa a largura e a altura do modelo aberto na área visível
  const scale = slide
    ? Math.min((0.8 * visibleWidth) / openSize.x, (0.8 * visibleHeight) / openSize.y)
    : targetSize / maxDim
  const offset = center.clone().multiplyScalar(-scale)

  // Produto: câmera fixa. Mede o modelo na tela (fechado e aberto) e acha escala e posição
  // que o deixam centralizado na horizontal e na vertical nos dois estados.
  const camera = useThree((s) => s.camera) as PerspectiveCamera
  const group = useRef<Group>(null)
  const fit = useRef({ xc: 0, yc: 0, xo: 0, yo: 0 })
  useLayoutEffect(() => {
    const g = group.current
    if (!slide || !g) return
    camera.lookAt(0, 0, 0)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()

    const setState = (a: number) => {
      for (const sl of rig.sliders) {
        sl.obj.position.x = sl.baseX + sl.travel * a
        sl.obj.position.y = sl.baseY + sl.dy * a
      }
      for (const l of rig.lifters) l.obj.position.y = l.baseY + l.dy * a
      if (rig.pcb) {
        rig.pcb.rotation.x = PCB_TILT * a
        rig.pcb.position.y = rig.pcb.userData.baseY + rig.pcbDy * a
      }
    }
    const v = new Vector3()
    const measure = (a: number, k: number, x: number, y: number) => {
      setState(a)
      g.scale.setScalar(scale * k)
      g.position.set(x, y, 0)
      g.updateMatrixWorld(true)
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
      // Uma caixa por peça (mais justa que uma caixa só para o conjunto todo)
      for (const part of scene.children) {
        const box = new Box3().setFromObject(part)
        if (box.isEmpty()) continue
        for (const px of [box.min.x, box.max.x])
          for (const py of [box.min.y, box.max.y])
            for (const pz of [box.min.z, box.max.z]) {
              v.set(px, py, pz).project(camera)
              minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x)
              minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y)
            }
      }
      return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, w: maxX - minX, h: maxY - minY }
    }
    const unitY = CAMERA_DISTANCE * Math.tan((FOV / 2) * (Math.PI / 180)) // mundo por unidade de tela
    const unitX = unitY * (width / height)
    const center = (a: number, k: number) => {
      let x = 0
      let y = 0
      for (let i = 0; i < 5; i++) {
        const m = measure(a, k, x, y)
        x -= m.cx * unitX
        y -= m.cy * unitY
      }
      return { x, y }
    }
    // Escala: o modelo aberto ocupa até 90% da altura e 94% da largura da janela
    let k = 1
    const o1 = center(1, k)
    const m1 = measure(1, k, o1.x, o1.y)
    k = Math.min((0.9 * 2) / m1.h, (0.94 * 2) / m1.w)
    const c = center(0, k)
    const o = center(1, k)
    fit.current = { xc: c.x, yc: c.y, xo: o.x, yo: o.y }
    setState(amount.current)
    g.scale.setScalar(scale * k)
  }, [slide, rig, scale, width, height, camera])

  useFrame(() => {
    const g = group.current
    if (!slide || !g) return
    g.position.x = MathUtils.lerp(fit.current.xc, fit.current.xo, amount.current)
    g.position.y = MathUtils.lerp(fit.current.yc, fit.current.yo, amount.current)
  })

  return (
    <group ref={group} position={slide ? undefined : offset} scale={slide ? undefined : scale}>
      <primitive object={scene} />
    </group>
  )
}

useGLTF.preload(HERO_MODEL_URL)

// Monta o filho só quando a seção chega perto da tela (evita baixar o modelo do Produto de cara)
function RenderWhenNear({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setNear(true)
          io.disconnect()
        }
      },
      { rootMargin: '100% 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return <div ref={ref} className="viewer-slot">{near && children}</div>
}

function Viewer({ url, slide, shifted }: { url: string; slide: boolean; shifted: boolean }) {
  // No Produto o modelo fica parado, visto de frente, para as peças se moverem só nos eixos da tela
  const fixed = slide
  return (
    <div className={fixed ? 'viewer fixed' : 'viewer'} aria-label="Modelo 3D interativo">
      <Loader />
      <Canvas camera={{ position: fixed ? FIXED_CAMERA_POSITION : CAMERA_POSITION, fov: FOV }}>
        <ShiftView enabled={shifted} />
        <hemisphereLight args={['#ECF0F1', '#3498DB', 1.1]} />
        <directionalLight position={[5, 8, 4]} intensity={2} />
        <directionalLight position={[-5, 3, -4]} intensity={0.8} color="#F8C957" />
        <Suspense fallback={null}>
          <Model url={url} slide={slide} />
        </Suspense>
        <EffectComposer>
          <Bloom luminanceThreshold={0.9} intensity={0.7} radius={0.4} mipmapBlur />
        </EffectComposer>
        <OrbitControls
          enableZoom={false}
          enablePan={false}
          enableRotate={!fixed}
          autoRotate={!fixed}
          autoRotateSpeed={0.2}
        />
      </Canvas>
    </div>
  )
}

function Loader() {
  const { active, progress } = useProgress()
  if (!active) return null
  return <div className="loader">Carregando modelo… {Math.round(progress)}%</div>
}

// Seções do menu: o `id` precisa ser igual ao id da <section> correspondente
const SECTIONS = [
  { id: 'inicio', label: 'Início' },
  { id: 'proposito', label: 'Propósito' },
  { id: 'time', label: 'Membros' },
  { id: 'produto', label: 'Produto' },
  { id: 'desenvolvimento', label: 'Cronograma' },
]

// Descobre qual seção está na tela, para destacar o link do menu
function useActiveSection(ids: string[]) {
  const [active, setActive] = useState(ids[0])
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) setActive(entry.target.id)
      },
      { rootMargin: '-40% 0px -55% 0px' },
    )
    for (const id of ids) {
      const el = document.getElementById(id)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [ids])
  return active
}

const SECTION_IDS = SECTIONS.map((s) => s.id)

const SCROLL_LOCK_MS = 900 // tempo em que novas rolagens são ignoradas durante a descida
const MIN_WIDTH_FULLPAGE = 800 // em telas menores, a rolagem volta ao normal

// Rolagem "por página": uma rolagem (roda do mouse, setas, PageDown ou deslize)
// leva direto para a seção seguinte ou anterior, sem parar no meio.
function useFullPageScroll(ids: string[]) {
  useEffect(() => {
    let locked = false

    // Posição de rolagem de cada seção (a primeira é o topo; as outras
    // ficam logo abaixo do header, que gruda no topo)
    const targets = () => {
      const headerHeight = document.querySelector('.header')?.getBoundingClientRect().height ?? 0
      return ids.map((id, i) =>
        i === 0
          ? 0
          : (document.getElementById(id)?.getBoundingClientRect().top ?? 0) +
            window.scrollY -
            headerHeight,
      )
    }

    const go = (direction: 1 | -1) => {
      if (locked || window.innerWidth <= MIN_WIDTH_FULLPAGE) return
      const tops = targets()
      let current = 0
      tops.forEach((top, i) => {
        if (Math.abs(top - window.scrollY) < Math.abs(tops[current] - window.scrollY)) current = i
      })
      const next = Math.min(Math.max(current + direction, 0), tops.length - 1)
      if (next === current) return
      locked = true
      window.scrollTo({ top: tops[next], behavior: 'smooth' })
      window.setTimeout(() => (locked = false), SCROLL_LOCK_MS)
    }

    const onWheel = (e: WheelEvent) => {
      if (window.innerWidth <= MIN_WIDTH_FULLPAGE) return
      e.preventDefault() // impede a rolagem normal, no meio do caminho
      if (Math.abs(e.deltaY) > 4) go(e.deltaY > 0 ? 1 : -1)
    }

    const onKey = (e: KeyboardEvent) => {
      if (window.innerWidth <= MIN_WIDTH_FULLPAGE) return
      if (['ArrowDown', 'PageDown', ' '].includes(e.key) && !e.shiftKey) go(1)
      else if (['ArrowUp', 'PageUp'].includes(e.key) || (e.key === ' ' && e.shiftKey)) go(-1)
      else return
      e.preventDefault()
    }

    let touchStartY = 0
    const onTouchStart = (e: TouchEvent) => (touchStartY = e.touches[0].clientY)
    const onTouchEnd = (e: TouchEvent) => {
      const delta = touchStartY - e.changedTouches[0].clientY
      if (Math.abs(delta) > 40) go(delta > 0 ? 1 : -1)
    }

    window.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('keydown', onKey)
    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    return () => {
      window.removeEventListener('wheel', onWheel)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchend', onTouchEnd)
    }
  }, [ids])
}

function Header() {
  const active = useActiveSection(SECTION_IDS)
  return (
    <header className="header">
      <nav aria-label="Seções da página">
        {SECTIONS.map(({ id, label }) => (
          <a
            key={id}
            href={`#${id}`}
            className={active === id ? 'active' : undefined}
            aria-current={active === id ? 'true' : undefined}
          >
            {label}
          </a>
        ))}
      </nav>
    </header>
  )
}

// Troque pelo endereço da página do projeto no Catarse
const CATARSE_URL = 'https://www.catarse.me/'

// Fotos do carrossel (arquivos em public/gallery) e suas legendas — edite aqui
const SLIDES = [
  {
    img: '3.jpg',
    alt: 'Equipe com os troféus',
    caption:
      'Nascemos como um grupo de alunos de Engenharia de Computação na\nPUC Minas, fascinados por hardware, software e impressão 3D.',
  },
  {
    img: '1.jpg',
    alt: 'Apresentação do projeto no palco da PUC Minas',
    caption: 'Apresentamos o nosso protótipo para o colegiado na Eng Comp Day.',
  },
  {
    img: '2.jpg',
    alt: 'Visitante jogando no tabuleiro iluminado',
    caption:
      'Validamos o nosso protótipo na feira de carreiras da PUC Minas, obtendo o feedback do público.',
  },
  {
    img: '4.jpg',
    alt: 'Equipe no estande da PUC Aberta',
    caption:
      'Contamos com a cooperação de diversos alunos e professores para tornarmos o projeto realidade.',
  },
]

// As fotos aparecem repetidas para o carrossel dar a volta sem buracos nas pontas
const ITEMS = [...SLIDES, ...SLIDES]
const SLIDE_INTERVAL_MS = 12000

function Carousel() {
  const [index, setIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const count = ITEMS.length
  const go = (i: number) => setIndex((i + count) % count)

  // Posição de cada foto em relação à atual, em círculo (-4 … 3): quem sai por um lado
  // reaparece do outro, longe da tela. Esse salto acontece fora da vista e sem animação.
  const prevD = useRef<number[]>([])
  const ds = ITEMS.map((_, i) => ((i - index + count + count / 2) % count) - count / 2)
  const jumped = ds.map((d, i) => prevD.current[i] !== undefined && Math.abs(d - prevD.current[i]) > 1)
  useEffect(() => {
    prevD.current = ds
  })

  // Troca sozinho de foto, a menos que o mouse esteja em cima
  useEffect(() => {
    if (paused) return
    const id = window.setInterval(() => setIndex((i) => (i + 1) % count), SLIDE_INTERVAL_MS)
    return () => window.clearInterval(id)
  }, [paused, count])

  return (
    <div
      className="carousel"
      role="region"
      aria-roledescription="carrossel"
      aria-label="Fotos do projeto"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {ITEMS.map(({ img, alt, caption }, i) => (
        <figure
          key={i}
          className="carousel-slide"
          data-center={ds[i] === 0}
          style={{ '--d': ds[i], transition: jumped[i] ? 'none' : undefined } as React.CSSProperties}
          onClick={() => go(i)}
        >
          <img src={`${import.meta.env.BASE_URL}gallery/${img}`} alt={alt} decoding="async" />
          <figcaption>{caption}</figcaption>
        </figure>
      ))}

      <button className="carousel-btn prev" onClick={() => go(index - 1)} aria-label="Foto anterior">
        ‹
      </button>
      <button className="carousel-btn next" onClick={() => go(index + 1)} aria-label="Próxima foto">
        ›
      </button>
    </div>
  )
}

// Dados públicos tirados do perfil da organização no GitHub (Chess-Game-Challenge/.github).
// As fotos ficam em public/team.
type Person = {
  name: string
  role: string
  about?: string
  photo: string
  link: string
  linkLabel: string
}

const MEMBERS: Person[] = [
  {
    name: 'Rafael Brandão',
    role: 'Hardware',
    about:
      'Projeto do circuito elétrico, matriz de sensores, interface visual com LEDs e montagem da estrutura do tabuleiro.',
    photo: 'rafael.png',
    link: 'https://github.com/RafaelBrandaoBastos',
    linkLabel: 'GitHub',
  },
  {
    name: 'Marcos Dias',
    role: 'Software & Updates',
    about:
      'Desenvolvimento do código-fonte principal, lógica de regras, firmware embarcado e atualizações de sistema.',
    photo: 'marcos.jpg',
    link: 'https://github.com/marcoscdias',
    linkLabel: 'GitHub',
  },
  {
    name: 'Rodrigo Rocha',
    role: 'Impressão 3D',
    about:
      'Suporte na montagem do circuito elétrico e fornecimento de filamento para estrutura do tabuleiro.',
    photo: 'rodrigo.png',
    link: '',
    linkLabel: '',
  },
]

const COLLABORATORS: Person[] = [
  {
    name: 'Pedro Carneiro',
    role: 'Colaborador',
    photo: 'carneiro.png',
    link: 'https://www.linkedin.com/in/pedro-carneiro-rabetim-11156222a/',
    linkLabel: 'LinkedIn',
  },
  {
    name: 'Prof. Mario B.',
    role: 'Professor',
    photo: 'mario.png',
    link: 'https://www.linkedin.com/in/mario-buratto-047b3630/',
    linkLabel: 'LinkedIn',
  },
  {
    name: 'Prof. Ilo Ribeiro',
    role: 'Professor',
    photo: 'ilo.png',
    link: 'https://www.linkedin.com/in/ilorivero/',
    linkLabel: 'LinkedIn',
  },
]

function PersonCard({
  person: { name, role, about, photo, link, linkLabel },
  variant,
}: {
  person: Person
  variant: 'member' | 'collab'
}) {
  return (
    <article className={`person ${variant}`}>
      <img className="avatar" src={`${import.meta.env.BASE_URL}team/${photo}`} alt={name} />
      <div className="info">
        <strong>{name}</strong>
        <span className="role">{role}</span>
        {about && <p>{about}</p>}
        {link && (
          <a href={link} target="_blank" rel="noopener noreferrer">
            {linkLabel}
          </a>
        )}
      </div>
    </article>
  )
}

// Etapas do roadmap (edite aqui)
// Itens do cronograma. Vêm do GitHub Project (npm run roadmap gera public/roadmap/roadmap.json);
// enquanto o arquivo não existir, aparecem estes de exemplo.
type RoadmapItem = {
  title: string
  text: string
  date?: string // criação da issue (não é usada para o ano)
  start?: string | null // Start date do Project
  end?: string | null // End date do Project
  status?: string | null
  image?: string | null
}

const ROADMAP_YEARS = [2025, 2026, 2027]

const ROADMAP_FALLBACK: RoadmapItem[] = []

function useRoadmap() {
  const [items, setItems] = useState<RoadmapItem[]>(ROADMAP_FALLBACK)
  useEffect(() => {
    let cancelled = false
    fetch(`${import.meta.env.BASE_URL}roadmap/roadmap.json`, { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((data: RoadmapItem[]) => {
        if (!cancelled && Array.isArray(data) && data.length) setItems(data)
      })
      .catch(() => {}) // sem o arquivo, fica o de exemplo
    return () => {
      cancelled = true
    }
  }, [])
  return items
}

// O ano do item vem só do End Date do Project (ou do StartDate); sem datas, o item não aparece
function yearOf(item: RoadmapItem) {
  return Number((item.end ?? item.start ?? '').slice(0, 4))
}

function formatDate(iso?: string | null) {
  if (!iso) return ''
  const [y, m, d] = iso.split('-')
  return `${d}/${m}/${y}`
}

function YearPanel({ year, items }: { year: number; items: RoadmapItem[] }) {
  // A foto do topo é a do tópico selecionado; começa no último que tem foto
  const lastWithImage = items.map((i) => !!i.image).lastIndexOf(true)
  const [picked, setPicked] = useState<number | null>(null)
  const active = picked ?? lastWithImage
  const image = items[active]?.image
  return (
    <article className="year-panel">
      <h3 className="year-label">{year}</h3>
      {image ? (
        <img
          className="year-photo"
          src={`${import.meta.env.BASE_URL}roadmap/${image}`}
          alt={items[active].title}
          loading="lazy"
        />
      ) : (
        <div className="year-photo empty" />
      )}
      {items.length ? (
        <ul className="year-list">
          {items.map((item, i) => (
            <li key={item.title + i}>
              <button
                type="button"
                className={i === active ? 'active' : undefined}
                onMouseEnter={() => item.image && setPicked(i)}
                onFocus={() => item.image && setPicked(i)}
                onClick={() => item.image && setPicked(i)}
              >
                <span className="mark">{item.status === 'Done' ? '✓' : '○'}</span>
                <span className="topic">
                  <strong>{item.title}</strong>
                  {item.text && <small>{item.text}</small>}
                  <time>{formatDate(item.end ?? item.start)}</time>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="year-empty">Em breve</p>
      )}
    </article>
  )
}

function Roadmap() {
  const items = useRoadmap()
  return (
    <div className="years">
      {ROADMAP_YEARS.map((year) => (
        <YearPanel key={year} year={year} items={items.filter((i) => yearOf(i) === year)} />
      ))}
    </div>
  )
}

// true quando a página já desceu da tela inicial
function useScrolledPastHero() {
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > window.innerHeight * 0.4)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  return scrolled
}

function App() {
  useFullPageScroll(SECTION_IDS)
  const scrolled = useScrolledPastHero()

  return (
    <>
      <main>
        <section id="inicio" className="page">
          <div className="text">
        <h1>
          Conheça o ?
        </h1>
        <p>
          O companheiro ideal para suas partidas de xadrez.
        </p>
          </div>

          {/* Canto superior esquerdo da tela inicial */}
          <p className={scrolled ? 'support corner' : 'support'}>
            Garanta o seu em{' '}
            <a
              className="catarse"
              href={CATARSE_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Catarse"
            >
              <img src={`${import.meta.env.BASE_URL}catarse-logo.webp`} alt="Catarse" />
            </a>
          </p>

          <Viewer url={HERO_MODEL_URL} slide={false} shifted />
        </section>

        {/* Fica no rodapé da 1ª seção e gruda no topo ao rolar (position: sticky) */}
        <Header />

        <section id="proposito" className="section">
          <Carousel />
        </section>

        <section id="time" className="section">
          <h2 className="sr-only">Membros</h2>
          {MEMBERS.map((p) => (
            <PersonCard key={p.name} person={p} variant="member" />
          ))}
          <h3 className="group-title">Colaboradores</h3>
          {COLLABORATORS.map((p) => (
            <PersonCard key={p.name} person={p} variant="collab" />
          ))}
        </section>

        <section id="produto" className="section">
          <div className="product-stage">
            <RenderWhenNear>
              <Viewer url={PRODUCT_MODEL_URL} slide shifted={false} />
            </RenderWhenNear>
          </div>
        </section>

        <section id="desenvolvimento" className="section">
          <h2 className="sr-only">Cronograma</h2>
          <Roadmap />
        </section>
      </main>
    </>
  )
}

export default App
