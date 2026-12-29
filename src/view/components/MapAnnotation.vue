<script setup lang="ts">
import { computed } from 'vue'
import { highlightSegments } from '../../core/search'
import { useLoreStore } from '../lore-context'

const props = defineProps<{ text: string }>()
const store = useLoreStore()
const segments = computed(() => highlightSegments(props.text, store.state.searchResult.tokens))
const matching = computed(() => segments.value.some(s => s.mark))
</script>

<template>
  <details class="rl-map-note" :open="matching" @click.stop @dblclick.stop @pointerdown.stop @keydown.stop>
    <summary>批注</summary>
    <div><template v-for="(s, i) in segments" :key="i"><mark v-if="s.mark">{{ s.text }}</mark><template v-else>{{ s.text }}</template></template></div>
  </details>
</template>

<style scoped>
.rl-map-note { margin-top: 3px; font: 400 .84em/1.55 var(--rl-font-content); color: var(--rl-text-muted) }
.rl-map-note summary { cursor: pointer; width: fit-content }
.rl-map-note mark { background: var(--text-highlight-bg, var(--rl-accent-wash)); color: inherit; font-weight: 600 }
.rl-map-note div { max-width: 19em; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text }
</style>
