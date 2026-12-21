<script setup>
import { computed, ref, watch } from "vue";
import { googleMapsUrl, lookupPlace } from "@/domain/resultMap";

const props = defineProps({ point: { type: Object, required: true } });
const place = ref("");
const maps = computed(() => googleMapsUrl(props.point));

watch(() => props.point, async (point, _, onCleanup) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  place.value = "";
  onCleanup(() => {
    clearTimeout(timer);
    controller.abort();
  });
  try {
    const name = await lookupPlace(point, controller.signal);
    if (!controller.signal.aborted) place.value = name;
  } catch {
    // The approximate coordinates and map link remain usable.
  } finally {
    clearTimeout(timer);
  }
}, { immediate: true });
</script>

<template>
  <div class="presence-result-map">
    <div aria-live="polite">
      <p v-if="place" class="presence-place-name">地名の目安：{{ place }}付近</p>
    </div>
    <p>
      <a :href="maps" target="_blank" rel="noopener noreferrer">Google マップで開く</a>
    </p>
    <p v-if="place" class="meta">
      <small>地名の出典：<a href="https://maps.gsi.go.jp/" rel="noreferrer">国土地理院</a></small>
    </p>
  </div>
</template>

<style scoped>
.presence-result-map p {
  margin: 0 0 8px;
}

.presence-place-name {
  font-weight: 700;
}
</style>
