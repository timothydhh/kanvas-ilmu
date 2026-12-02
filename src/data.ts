import type { ClusterTheme, GraphNode, KnowledgeGraph, MaterialKind, SubCanvasItem, SubStage } from './types'

export const WORLD = { w: 3200, h: 2200 }

export const initialGraph: KnowledgeGraph = {
  clusters: [
    { id: 'c1', name: '1. Fundamentals & Text', theme: 'emerald', x: 200, y: 220, w: 760, h: 620, unlocked: true },
    { id: 'c2', name: '2. Representation', theme: 'indigo', x: 1120, y: 180, w: 740, h: 560, unlocked: true },
    { id: 'c3', name: '3. Models & Architecture', theme: 'amber', x: 2020, y: 320, w: 820, h: 700, unlocked: false },
    { id: 'c4', name: '4. Evaluation', theme: 'teal', x: 760, y: 1120, w: 760, h: 560, unlocked: false },
  ],
  nodes: [
    {
      id: 'n1', clusterId: 'c1', title: 'Tokenization', type: 'Core Concept', status: 'mastered', teamStatus: 'learning',
      x: 280, y: 330,
      takeaway: 'Text is split into small units (tokens) before a model can process it.',
      content: 'Tokenization breaks a sentence into tokens: words, sub-words, or characters. It is the first step before text can be turned into numbers. The tokenization scheme affects vocabulary size and how well a model handles rare or unseen words. Byte-Pair Encoding (BPE) is a common sub-word method.',
      comments: [{ author: 'Rina', text: 'BPE is sub-word tokenization, right?' }],
      quiz: { q: 'What does tokenization produce?', options: ['Random numbers', 'Tokens', 'Images'], answer: 1 },
    },
    {
      id: 'n2', clusterId: 'c1', title: 'Stop Words', type: 'Technique', status: 'learning', teamStatus: 'mastered',
      x: 640, y: 330,
      takeaway: 'Very common words that classic pipelines drop to reduce noise.',
      content: 'Stop words like "and", "the", and "of" are often removed in classic NLP pipelines so the model focuses on meaningful words. Modern context-based models usually keep them, because they carry grammatical signal.',
      comments: [],
      quiz: { q: 'Do transformer models usually remove stop words?', options: ['Yes, always', 'No, they usually keep them'], answer: 1 },
    },
    {
      id: 'n3', clusterId: 'c1', title: 'Stemming & Lemmatization', type: 'Technique', status: 'review', teamStatus: 'learning',
      x: 460, y: 600,
      takeaway: 'Reduce words to a base form so "running" and "ran" match.',
      content: 'Stemming chops word endings with simple rules ("running" → "run"). Lemmatization uses a dictionary and part of speech to find the true base form ("better" → "good"). Lemmatization is more accurate; stemming is faster.',
      comments: [],
    },
    {
      id: 'n4', clusterId: 'c2', title: 'One-Hot Encoding', type: 'Core Concept', status: 'new', teamStatus: 'mastered',
      x: 1200, y: 290,
      takeaway: 'Each word becomes a vector with a single 1 and zeros everywhere else.',
      content: 'One-hot encoding gives every vocabulary word its own dimension. It is simple but produces huge, sparse vectors and says nothing about which words are similar.',
      comments: [],
    },
    {
      id: 'n5', clusterId: 'c2', title: 'TF-IDF', type: 'Technique', status: 'new',
      x: 1540, y: 290,
      takeaway: 'Weights words by how often they appear in a document versus the whole corpus.',
      content: 'Term Frequency–Inverse Document Frequency scores a word higher when it is frequent in one document but rare across others. It is a strong baseline for search and document classification.',
      comments: [],
    },
    {
      id: 'n6', clusterId: 'c2', title: 'Word Embeddings', type: 'Core Concept', status: 'new',
      x: 1370, y: 520,
      takeaway: 'Words map to dense vectors where similar meanings sit close together.',
      content: 'Embeddings turn tokens into fixed-size dense vectors. Words with similar meaning end up near each other in vector space. Word2Vec and GloVe are classic examples.',
      comments: [],
      quiz: { q: 'In an embedding space, similar words are…', options: ['Far apart', 'Close together', 'Identical vectors'], answer: 1 },
    },
    {
      id: 'n7', clusterId: 'c3', title: 'Recurrent Networks', type: 'Core Concept', status: 'new',
      x: 2100, y: 440,
      takeaway: 'Process a sequence one token at a time while carrying a hidden state.',
      content: 'RNNs read input step by step and pass a hidden state forward. LSTMs and GRUs add gates that help them remember information over longer sequences.',
      comments: [],
    },
    {
      id: 'n8', clusterId: 'c3', title: 'Attention', type: 'Core Concept', status: 'new',
      x: 2500, y: 440,
      takeaway: 'The model weighs which tokens matter most for each other token.',
      content: 'Attention computes relevance scores between tokens so the model can focus on the parts of the input that matter. It is the foundation of the Transformer architecture.',
      comments: [],
    },
    {
      id: 'n9', clusterId: 'c3', title: 'Transformer', type: 'Core Concept', status: 'new',
      x: 2300, y: 740,
      takeaway: 'Stacks of self-attention layers that process all tokens in parallel.',
      content: 'Transformers drop recurrence and use self-attention plus feed-forward layers. Because every token is processed in parallel, they train efficiently on large datasets. GPT and BERT are both Transformers.',
      comments: [],
    },
    {
      id: 'n10', clusterId: 'c4', title: 'Confusion Matrix', type: 'Technique', status: 'new',
      x: 840, y: 1230,
      takeaway: 'A table of true/false positives and negatives for a classifier.',
      content: 'A confusion matrix counts how predictions line up with the true labels. Most classification metrics are computed from its four cells.',
      comments: [],
    },
    {
      id: 'n11', clusterId: 'c4', title: 'Precision & Recall', type: 'Technique', status: 'new',
      x: 1200, y: 1230,
      takeaway: 'Two sides of prediction quality: being right vs. being complete.',
      content: 'Precision is the share of positive predictions that are correct. Recall is the share of actual positives that were found. F1 balances the two.',
      comments: [],
    },
    {
      id: 'n12', clusterId: 'c4', title: 'BLEU Score', type: 'Technique', status: 'new',
      x: 1020, y: 1470,
      takeaway: 'Measures n-gram overlap between generated text and reference text.',
      content: 'BLEU compares a generated translation to one or more references by counting matching n-grams, with a penalty for outputs that are too short.',
      comments: [],
    },
  ],
  edges: [
    { id: 'e1', from: 'n1', to: 'n2', label: 'used in' },
    { id: 'e2', from: 'n1', to: 'n3', label: 'used in' },
    { id: 'e3', from: 'n1', to: 'n4', label: 'prerequisite of' },
    { id: 'e4', from: 'n3', to: 'n5', label: 'used in' },
    { id: 'e5', from: 'n4', to: 'n6', label: 'prerequisite of' },
    { id: 'e6', from: 'n6', to: 'n7', label: 'prerequisite of' },
    { id: 'e7', from: 'n7', to: 'n8', label: 'prerequisite of' },
    { id: 'e8', from: 'n8', to: 'n9', label: 'prerequisite of' },
    { id: 'e9', from: 'n10', to: 'n11', label: 'prerequisite of' },
    { id: 'e10', from: 'n9', to: 'n12', label: 'evaluated by' },
    { id: 'e11', from: 'n6', to: 'n11', label: 'evaluated by' },
  ],
}

const TEMPLATES: Record<MaterialKind, string[]> = {
  ppt: ['Overview', 'Key idea', 'Worked example', 'How it connects', 'Common pitfalls', 'Summary'],
  photo: ['Concept map', 'Process diagram', 'Architecture sketch', 'Before & after', 'Annotated example', 'Cheat sheet'],
  notes: ['Definition', 'Key points', 'Rules & formulas', 'Examples', 'Review questions', 'Summary'],
}
const KIND_WORD: Record<MaterialKind, string> = { ppt: 'Slide', photo: 'Diagram', notes: 'Note' }
const STAGES: SubStage[] = ['Input', 'Core Concept', 'Output']
const THEMES: ClusterTheme[] = ['emerald', 'indigo', 'amber', 'teal']

/** Deterministic material for one node. Each node gets its own set of cards. */
export function buildSubItems(node: Pick<GraphNode, 'id' | 'title' | 'takeaway'>, kind: MaterialKind): SubCanvasItem[] {
  const h = hash(node.id + kind)
  const count = 4 + (h % 3)
  return Array.from({ length: count }, (_, i) => {
    const template = TEMPLATES[kind][i]
    const stage = STAGES[Math.min(2, Math.floor((i * 3) / count))]
    return {
      id: `${node.id}-${kind}-${i}`,
      order: i,
      stage,
      badge: `${KIND_WORD[kind]} ${i + 1} • ${template}`,
      title: `${template}: ${node.title}`,
      desc: i === 0 ? node.takeaway : `${template} for ${node.title}, ${stage.toLowerCase()} stage.`,
      accent: THEMES[(h + i) % THEMES.length],
      x: 0,
      y: 0,
      sourceNodeId: node.id,
      sourceTitle: node.title,
    }
  })
}

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}
