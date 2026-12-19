// Busca as issues públicas do repositório OpenBeta (as mesmas do GitHub Project
// ChessProject) e gera public/roadmap/roadmap.json com título, texto, data e imagem.
// As imagens são baixadas para public/roadmap/, então o site não depende de links do GitHub.
//
// Uso: npm run roadmap
// Tudo é público: não precisa de token. O ano de cada item vem do End Date (ou StartDate)
// do Project. Se bater no limite de requisições da API, defina GITHUB_TOKEN no PowerShell.

import { mkdir, writeFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ORG = 'Chess-Game-Challenge'
const PROJECT_NUMBER = 4
const REPOS = ['OpenBeta'] // repositórios públicos com as issues do cronograma

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
const headers = {
  Accept: 'application/vnd.github+json',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
}
const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'roadmap')

async function fetchIssues(repo) {
  const res = await fetch(`https://api.github.com/repos/${ORG}/${repo}/issues?state=all&per_page=100&direction=asc`, { headers })
  if (!res.ok) throw new Error(`${repo}: HTTP ${res.status}`)
  return (await res.json()).filter((i) => !i.pull_request)
}

// Primeira imagem do corpo (tag <img> ou markdown)
function firstImageUrl(body = '') {
  const html = /<img[^>]+src="([^"]+)"/i.exec(body)
  if (html) return html[1]
  const md = /!\[[^\]]*\]\((\S+?)(?:\s+"[^"]*")?\)/.exec(body)
  return md ? md[1] : null
}

// Primeiro parágrafo de texto do corpo, sem imagens, links ou marcações
function summary(body = '') {
  const text = body
    .replace(/<img[^>]*>/gi, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_`>]/g, '')
  const para = text.split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).find(Boolean) ?? ''
  return para.length > 280 ? para.slice(0, 277).trimEnd() + '…' : para
}

// Baixa a imagem e salva reduzida (até 1000 px de largura) em WebP, para o site carregar rápido
async function download(url, name) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const file = `${name}.webp`
  await sharp(Buffer.from(await res.arrayBuffer()))
    .rotate()
    .resize({ width: 1000, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toFile(join(outDir, file))
  return file
}

// StartDate / End Date do Project. O Project é público, então a própria página dele entrega
// esses dados sem token (é o mesmo endereço que o site do GitHub usa). Não é uma API
// documentada: se o GitHub mudar, o script avisa e os itens ficam sem data.
async function projectDates() {
  const map = new Map()
  try {
    const page = await (await fetch(`https://github.com/orgs/${ORG}/projects/${PROJECT_NUMBER}`)).text()
    const json = (id) => {
      const m = new RegExp(`id="${id}"[^>]*>(.*?)</script>`, 's').exec(page)
      return m ? JSON.parse(m[1]) : null
    }
    const memexId = json('memex-data').id
    const columns = json('memex-columns-data')
    const startId = columns.find((c) => c.dataType === 'date' && /start|in[ií]cio/i.test(c.name))?.id
    const endId = columns.find((c) => c.dataType === 'date' && /end|fim|t[eé]rmino/i.test(c.name))?.id
    if (!startId && !endId) throw new Error('campos de data (StartDate/End Date) não encontrados no Project')

    const fields = [startId, endId].filter(Boolean).map((id) => `visibleFields%5B%5D=${id}`).join('&')
    const res = await fetch(`https://github.com/memexes/${memexId}/paginated_items?${fields}&q=`, {
      headers: { Accept: 'application/json' },
    })
    const data = await res.json()
    const nodes = [...(data.nodes ?? []), ...(data.groupedItems ?? []).flatMap((g) => g.nodes)]
    const day = (v) => v?.value?.slice(0, 10) ?? null
    for (const n of nodes) {
      const vals = Object.fromEntries(n.memexProjectColumnValues.map((v) => [v.memexProjectColumnId, v.value]))
      const number = vals.Title?.number
      const repo = vals.Repository?.name
      if (number && repo) map.set(`${repo}#${number}`, { start: day(vals[startId]), end: day(vals[endId]) })
    }
  } catch (e) {
    console.warn(`Não consegui ler as datas do Project (${e.message}). Os itens ficam sem data.`)
  }
  return map
}

const dates = await projectDates()
const issues = (await Promise.all(REPOS.map(fetchIssues))).flat()
issues.sort((a, b) => a.created_at.localeCompare(b.created_at))

await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })

const result = []
for (const [i, issue] of issues.entries()) {
  let image = null
  const url = firstImageUrl(issue.body ?? '')
  if (url) {
    try {
      image = await download(url, `item-${i + 1}`)
    } catch (e) {
      console.warn(`Imagem de "${issue.title}" não baixada (${e.message})`)
    }
  }
  const d = dates.get(`${issue.repository_url.split('/').pop()}#${issue.number}`)
  result.push({
    title: issue.title,
    text: summary(issue.body ?? ''),
    date: issue.created_at.slice(0, 10),
    start: d?.start ?? null,
    end: d?.end ?? null,
    status: issue.state === 'closed' ? 'Done' : 'Open',
    image,
    url: issue.html_url,
  })
}

await writeFile(join(outDir, 'roadmap.json'), JSON.stringify(result, null, 2))
console.log(`${result.length} itens salvos em public/roadmap/ (${result.filter((r) => r.image).length} com imagem).`)
