import type { KnowledgeGraph, SubCanvasItem, MaterialKind, ClusterTheme } from './types'

export const WORLD = { w: 3200, h: 2200 }

export const initialGraph: KnowledgeGraph = {
  clusters: [
    { id: 'c1', name: '1. Fundamental & Teks', theme: 'emerald', x: 200, y: 220, w: 760, h: 620, unlocked: true },
    { id: 'c2', name: '2. Representasi', theme: 'indigo', x: 1120, y: 180, w: 740, h: 560, unlocked: false },
    { id: 'c3', name: '3. Model & Arsitektur', theme: 'amber', x: 2020, y: 320, w: 820, h: 700, unlocked: false },
    { id: 'c4', name: '4. Evaluasi', theme: 'teal', x: 760, y: 1120, w: 760, h: 560, unlocked: false },
  ],
  nodes: [
    {
      id: 'n1', clusterId: 'c1', title: 'Tokenisasi', type: 'Konsep Inti', status: 'paham',
      teamStatus: 'belajar', x: 300, y: 320,
      takeaway: 'Teks dipecah jadi unit kecil (token) sebelum diproses.',
      content: 'Tokenisasi memecah kalimat menjadi token: kata, sub-kata, atau karakter. Ini langkah pertama sebelum teks bisa diubah jadi angka. Pilihan skema tokenisasi memengaruhi ukuran vocab dan kemampuan menangani kata asing.',
      comments: [{ author: 'Rina', text: 'BPE itu sub-word kan?' }],
      quiz: { q: 'Tokenisasi menghasilkan?', options: ['Angka acak', 'Token', 'Gambar'], answer: 1 },
    },
    {
      id: 'n2', clusterId: 'c1', title: 'Stop Words', type: 'Teknik', status: 'belajar', x: 620, y: 420,
      takeaway: 'Kata umum yang sering dibuang untuk mengurangi noise.',
      content: 'Stop words seperti "dan", "yang", "di" sering dihapus pada pipeline klasik agar fokus ke kata bermakna. Pada model modern berbasis konteks, penghapusan ini sering tidak diperlukan.',
      comments: [],
    },
    {
      id: 'n3', clusterId: 'c2', title: 'Word Embedding', type: 'Konsep Inti', status: 'belum', x: 1240, y: 300,
      takeaway: 'Kata dipetakan ke vektor padat yang menangkap makna.',
      content: 'Embedding mengubah token menjadi vektor berdimensi tetap. Kata dengan makna serupa berdekatan di ruang vektor. Contoh: Word2Vec, GloVe.',
      comments: [],
    },
    {
      id: 'n4', clusterId: 'c3', title: 'Attention', type: 'Konsep Inti', status: 'belum', x: 2160, y: 460,
      takeaway: 'Model menimbang token mana yang penting bagi token lain.',
      content: 'Mekanisme attention menghitung skor relevansi antar token sehingga model fokus pada bagian input yang relevan. Fondasi arsitektur Transformer.',
      comments: [],
    },
    {
      id: 'n5', clusterId: 'c4', title: 'Precision & Recall', type: 'Teknik', status: 'belum', x: 900, y: 1240,
      takeaway: 'Dua sisi kualitas prediksi: tepat vs lengkap.',
      content: 'Precision = benar di antara yang diprediksi positif. Recall = benar di antara yang seharusnya positif. F1 menyeimbangkan keduanya.',
      comments: [],
    },
  ],
  edges: [
    { id: 'e1', from: 'n1', to: 'n2', label: 'dipakai di' },
    { id: 'e2', from: 'n1', to: 'n3', label: 'prasyarat dari' },
    { id: 'e3', from: 'n3', to: 'n4', label: 'prasyarat dari' },
    { id: 'e4', from: 'n4', to: 'n5', label: 'dipakai di' },
  ],
}

const STAGES: SubCanvasItem['stage'][] = ['Input', 'Konsep Inti', 'Output']
const THEMES: ClusterTheme[] = ['emerald', 'indigo', 'amber', 'teal']

/** Deterministic unique sub-canvas content per (node, kind). */
export function buildSubItems(nodeId: string, nodeTitle: string, kind: MaterialKind): SubCanvasItem[] {
  const kindLabel = kind === 'ppt' ? 'Slide' : kind === 'photo' ? 'Diagram' : 'Catatan'
  const count = 4 + (hash(nodeId) % 3) // 4..6 unique items
  const items: SubCanvasItem[] = []
  for (let i = 0; i < count; i++) {
    const stage = STAGES[i % 3]
    items.push({
      id: `${nodeId}-${kind}-${i}`,
      order: i,
      stage,
      badge: `${kindLabel} ${i + 1} • ${stage}`,
      title: `${nodeTitle} — ${kindLabel} ${i + 1}`,
      desc: `Materi ${kind} unik untuk "${nodeTitle}", bagian ${stage.toLowerCase()}.`,
      accent: THEMES[(hash(nodeId) + i) % THEMES.length],
      x: 380 + i * 320,
      y: 300 + (i % 2) * 120,
    })
  }
  return items
}

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}
