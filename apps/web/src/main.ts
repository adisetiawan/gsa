import { createPinia } from 'pinia'
import PrimeVue from 'primevue/config'
import { createApp } from 'vue'
import { createWebHistory } from 'vue-router'
import App from './App.vue'
import { createAppI18n } from './i18n'
import { createAppRouter } from './router'
import { useBrandingStore } from './stores/branding'
import { useSessionStore } from './stores/session'
import './style.css'

const app = createApp(App)
const pinia = createPinia()
const i18n = createAppI18n()
app.use(pinia)
app.use(i18n)
// Unstyled: components get their look from Tailwind pass-through (Volt components, added per screen).
app.use(PrimeVue, { unstyled: true })

const session = useSessionStore()
const sessionLoaded = session.load()
app.use(
  createAppRouter(
    createWebHistory(),
    () => (session.account ? session.roles : null),
    sessionLoaded,
  ),
)

document.documentElement.lang = i18n.global.locale.value
void useBrandingStore().load()
app.mount('#app')
