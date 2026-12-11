import { useLiveQuery } from '@tanstack/react-db'
import { useEffect, useState } from 'react'
import { HeaderBar } from './components/HeaderBar'
import { StrategyBoardView } from './components/StrategyBoardView'
import { WarRoomView } from './components/WarRoomView'
import { WatchdogView } from './components/WatchdogView'
import {
  type Incident,
  incidentsCollection,
  monitorsCollection,
  strategiesCollection,
} from './lib/collections'
import { type ActiveTab, useWarRoom } from './lib/war-room-ws'

export function App() {
  const { updatePresence } = useWarRoom()
  const [activeTab, setActiveTab] = useState<ActiveTab>('watchdog')
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null)
  const [draftIncident, setDraftIncident] = useState<Incident | null>(null)

  // Reactive live counters powered by TanStack DB
  const { data: monitors = [] } = useLiveQuery((q) =>
    q.from({ m: monitorsCollection })
  )
  const { data: incidents = [] } = useLiveQuery((q) =>
    q.from({ i: incidentsCollection })
  )
  const { data: strategies = [] } = useLiveQuery((q) =>
    q.from({ s: strategiesCollection })
  )

  useEffect(() => {
    updatePresence({ activeTab })
  }, [activeTab, updatePresence])

  const alertingMonitorsCount = monitors.filter(
    (m) => m.status === 'alerting'
  ).length
  const openIncidentsCount = incidents.filter(
    (i) => i.status === 'open' || i.status === 'investigating'
  ).length
  const activeStrategiesCount = strategies.filter(
    (s) => s.status === 'active' || s.status === 'draft'
  ).length

  const handleJumpToWarRoom = (incidentId?: string) => {
    if (incidentId) setSelectedIncidentId(incidentId)
    setActiveTab('war-room')
  }

  const handleDraftStrategyForIncident = (incident: Incident) => {
    setDraftIncident(incident)
    setActiveTab('strategies')
  }

  return (
    <div className="min-h-screen bg-[#070b12] text-slate-100">
      <HeaderBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        openIncidentsCount={openIncidentsCount}
        alertingMonitorsCount={alertingMonitorsCount}
        activeStrategiesCount={activeStrategiesCount}
      />

      <main className="mx-auto max-w-[1440px] px-4 py-6 lg:px-6">
        {activeTab === 'watchdog' ? (
          <WatchdogView onJumpToWarRoom={handleJumpToWarRoom} />
        ) : activeTab === 'war-room' ? (
          <WarRoomView
            selectedIncidentId={selectedIncidentId}
            onSelectIncident={setSelectedIncidentId}
            onDraftStrategyForIncident={handleDraftStrategyForIncident}
          />
        ) : (
          <StrategyBoardView
            draftIncident={draftIncident}
            onClearDraftIncident={() => setDraftIncident(null)}
            onOpenIncident={(id) => handleJumpToWarRoom(id)}
          />
        )}
      </main>
    </div>
  )
}

export default App
