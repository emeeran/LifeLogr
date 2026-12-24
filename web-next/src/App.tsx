import { useState } from 'react'
import './App.css'
import ConfirmDialogHost from './components/common/ConfirmDialogHost'
import ToasterHost from './components/common/ToasterHost'
import Transition from './components/common/Transition'
import AppShell from './components/layout/AppShell'
import SplashScreen from './components/layout/SplashScreen'
import { useMounted } from './composables/useMounted'
import { useSystemHealthStore } from './stores/systemHealth'
import { installExternalLinkInterceptor } from './utils/externalLink'
import { readStorage } from './utils/storage'

export default function App() {
  // The startup dedication splash shows when the memorial-title feature is on.
  const [showSplash, setShowSplash] = useState(() => readStorage('lifelogr-memorial-title', true))

  useMounted(() => {
    // Startup integrity report, listed in Settings → Data → Maintenance.
    void useSystemHealthStore.getState().load()
    // External hyperlinks (http/https/mailto/tel) open in a new tab.
    return installExternalLinkInterceptor()
  })

  return (
    <>
      <AppShell />
      <ToasterHost />
      <ConfirmDialogHost />
      <Transition name="splash-fade" show={showSplash}>
        <SplashScreen onDone={() => setShowSplash(false)} />
      </Transition>
    </>
  )
}
