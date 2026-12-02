import type { BoardSnapshot } from '../types'

/**
 * The prototype's sample NLP syllabus as a shared board. Used as the local
 * demo board and in tests. Keep it stable; add new fixtures instead of editing.
 */
export const demoBoard: BoardSnapshot = {
  "clusters": [
    {
      "id": "c1",
      "name": "1. Fundamentals & Text",
      "theme": "emerald",
      "x": 200,
      "y": 220,
      "w": 760,
      "h": 620
    },
    {
      "id": "c2",
      "name": "2. Representation",
      "theme": "indigo",
      "x": 1120,
      "y": 180,
      "w": 740,
      "h": 560
    },
    {
      "id": "c3",
      "name": "3. Models & Architecture",
      "theme": "amber",
      "x": 2020,
      "y": 320,
      "w": 820,
      "h": 700
    },
    {
      "id": "c4",
      "name": "4. Evaluation",
      "theme": "teal",
      "x": 760,
      "y": 1120,
      "w": 760,
      "h": 560
    }
  ],
  "nodes": [
    {
      "id": "n1",
      "clusterId": "c1",
      "kind": "concept",
      "title": "Tokenization",
      "type": "Core Concept",
      "takeaway": "Text is split into small units (tokens) before a model can process it.",
      "content": "Tokenization breaks a sentence into tokens: words, sub-words, or characters. It is the first step before text can be turned into numbers. The tokenization scheme affects vocabulary size and how well a model handles rare or unseen words. Byte-Pair Encoding (BPE) is a common sub-word method.",
      "x": 280,
      "y": 330,
      "fields": {
        "quiz": [
          {
            "q": "What does tokenization produce?",
            "options": [
              "Random numbers",
              "Tokens",
              "Images"
            ],
            "answer": 1
          }
        ]
      }
    },
    {
      "id": "n2",
      "clusterId": "c1",
      "kind": "concept",
      "title": "Stop Words",
      "type": "Technique",
      "takeaway": "Very common words that classic pipelines drop to reduce noise.",
      "content": "Stop words like \"and\", \"the\", and \"of\" are often removed in classic NLP pipelines so the model focuses on meaningful words. Modern context-based models usually keep them, because they carry grammatical signal.",
      "x": 640,
      "y": 330,
      "fields": {
        "quiz": [
          {
            "q": "Do transformer models usually remove stop words?",
            "options": [
              "Yes, always",
              "No, they usually keep them"
            ],
            "answer": 1
          }
        ]
      }
    },
    {
      "id": "n3",
      "clusterId": "c1",
      "kind": "concept",
      "title": "Stemming & Lemmatization",
      "type": "Technique",
      "takeaway": "Reduce words to a base form so \"running\" and \"ran\" match.",
      "content": "Stemming chops word endings with simple rules (\"running\" → \"run\"). Lemmatization uses a dictionary and part of speech to find the true base form (\"better\" → \"good\"). Lemmatization is more accurate; stemming is faster.",
      "x": 460,
      "y": 600
    },
    {
      "id": "n4",
      "clusterId": "c2",
      "kind": "concept",
      "title": "One-Hot Encoding",
      "type": "Core Concept",
      "takeaway": "Each word becomes a vector with a single 1 and zeros everywhere else.",
      "content": "One-hot encoding gives every vocabulary word its own dimension. It is simple but produces huge, sparse vectors and says nothing about which words are similar.",
      "x": 1200,
      "y": 290
    },
    {
      "id": "n5",
      "clusterId": "c2",
      "kind": "concept",
      "title": "TF-IDF",
      "type": "Technique",
      "takeaway": "Weights words by how often they appear in a document versus the whole corpus.",
      "content": "Term Frequency–Inverse Document Frequency scores a word higher when it is frequent in one document but rare across others. It is a strong baseline for search and document classification.",
      "x": 1540,
      "y": 290
    },
    {
      "id": "n6",
      "clusterId": "c2",
      "kind": "concept",
      "title": "Word Embeddings",
      "type": "Core Concept",
      "takeaway": "Words map to dense vectors where similar meanings sit close together.",
      "content": "Embeddings turn tokens into fixed-size dense vectors. Words with similar meaning end up near each other in vector space. Word2Vec and GloVe are classic examples.",
      "x": 1370,
      "y": 520,
      "fields": {
        "quiz": [
          {
            "q": "In an embedding space, similar words are…",
            "options": [
              "Far apart",
              "Close together",
              "Identical vectors"
            ],
            "answer": 1
          }
        ]
      }
    },
    {
      "id": "n7",
      "clusterId": "c3",
      "kind": "concept",
      "title": "Recurrent Networks",
      "type": "Core Concept",
      "takeaway": "Process a sequence one token at a time while carrying a hidden state.",
      "content": "RNNs read input step by step and pass a hidden state forward. LSTMs and GRUs add gates that help them remember information over longer sequences.",
      "x": 2100,
      "y": 440
    },
    {
      "id": "n8",
      "clusterId": "c3",
      "kind": "concept",
      "title": "Attention",
      "type": "Core Concept",
      "takeaway": "The model weighs which tokens matter most for each other token.",
      "content": "Attention computes relevance scores between tokens so the model can focus on the parts of the input that matter. It is the foundation of the Transformer architecture.",
      "x": 2500,
      "y": 440
    },
    {
      "id": "n9",
      "clusterId": "c3",
      "kind": "concept",
      "title": "Transformer",
      "type": "Core Concept",
      "takeaway": "Stacks of self-attention layers that process all tokens in parallel.",
      "content": "Transformers drop recurrence and use self-attention plus feed-forward layers. Because every token is processed in parallel, they train efficiently on large datasets. GPT and BERT are both Transformers.",
      "x": 2300,
      "y": 740
    },
    {
      "id": "n10",
      "clusterId": "c4",
      "kind": "concept",
      "title": "Confusion Matrix",
      "type": "Technique",
      "takeaway": "A table of true/false positives and negatives for a classifier.",
      "content": "A confusion matrix counts how predictions line up with the true labels. Most classification metrics are computed from its four cells.",
      "x": 840,
      "y": 1230
    },
    {
      "id": "n11",
      "clusterId": "c4",
      "kind": "concept",
      "title": "Precision & Recall",
      "type": "Technique",
      "takeaway": "Two sides of prediction quality: being right vs. being complete.",
      "content": "Precision is the share of positive predictions that are correct. Recall is the share of actual positives that were found. F1 balances the two.",
      "x": 1200,
      "y": 1230
    },
    {
      "id": "n12",
      "clusterId": "c4",
      "kind": "concept",
      "title": "BLEU Score",
      "type": "Technique",
      "takeaway": "Measures n-gram overlap between generated text and reference text.",
      "content": "BLEU compares a generated translation to one or more references by counting matching n-grams, with a penalty for outputs that are too short.",
      "x": 1020,
      "y": 1470
    }
  ],
  "edges": [
    {
      "id": "e1",
      "from": "n1",
      "to": "n2",
      "label": "used in"
    },
    {
      "id": "e2",
      "from": "n1",
      "to": "n3",
      "label": "used in"
    },
    {
      "id": "e3",
      "from": "n1",
      "to": "n4",
      "label": "prerequisite of"
    },
    {
      "id": "e4",
      "from": "n3",
      "to": "n5",
      "label": "used in"
    },
    {
      "id": "e5",
      "from": "n4",
      "to": "n6",
      "label": "prerequisite of"
    },
    {
      "id": "e6",
      "from": "n6",
      "to": "n7",
      "label": "prerequisite of"
    },
    {
      "id": "e7",
      "from": "n7",
      "to": "n8",
      "label": "prerequisite of"
    },
    {
      "id": "e8",
      "from": "n8",
      "to": "n9",
      "label": "prerequisite of"
    },
    {
      "id": "e9",
      "from": "n10",
      "to": "n11",
      "label": "prerequisite of"
    },
    {
      "id": "e10",
      "from": "n9",
      "to": "n12",
      "label": "custom",
      "customLabel": "evaluated by"
    },
    {
      "id": "e11",
      "from": "n6",
      "to": "n11",
      "label": "custom",
      "customLabel": "evaluated by"
    }
  ]
}
