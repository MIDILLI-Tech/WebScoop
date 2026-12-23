import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

function loadItems() {
  return fetch('/api/items').then((response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.json()
  })
}

function loadStats() {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('GET', '/api/stats')
    request.onload = () => {
      try {
        resolve(JSON.parse(request.responseText))
      } catch (error) {
        reject(error)
      }
    }
    request.onerror = () => reject(new Error('XHR failed'))
    request.send()
  })
}

function HomePage() {
  const [items, setItems] = useState(null)
  const [stats, setStats] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    Promise.all([loadItems(), loadStats()])
      .then(([itemsData, statsData]) => {
        if (!active) return
        setItems(itemsData.items)
        setStats(statsData)
        window.__fixtureFetched = itemsData.items.length
      })
      .catch((err) => {
        if (active) setError(String(err))
      })
    return () => {
      active = false
    }
  }, [])

  return (
    <section>
      <h1>React SPA fixture — Home</h1>
      <p>Rendered by React in the browser. This text only exists after JavaScript runs.</p>
      {error && <p role="alert">Error: {error}</p>}
      <p>
        <a href="/chunk.html">Module graph test page</a>
      </p>
      <p>
        <a href="/vite-cycle.html">Vite module graph test page</a>
      </p>
      <h2>Items loaded from /api/items</h2>
      {items ? (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              {item.name} — {item.price} ({item.category})
            </li>
          ))}
        </ul>
      ) : (
        <p>Loading items…</p>
      )}
      <h2>Stats loaded with XMLHttpRequest</h2>
      {stats ? (
        <p>Stats: {stats.visits} visits, {stats.categories} categories</p>
      ) : (
        <p>Loading stats…</p>
      )}
    </section>
  )
}

function AboutPage() {
  return (
    <section>
      <h1>About this React SPA fixture</h1>
      <p>This page is a client-side route rendered by React. The server always returns the same HTML shell.</p>
    </section>
  )
}

function App() {
  const [pathname, setPathname] = useState(window.location.pathname)

  useEffect(() => {
    window.__fixtureMounted = true
  }, [])

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const navigate = (event, target) => {
    event.preventDefault()
    if (target === window.location.pathname) return
    window.history.pushState({}, '', target)
    setPathname(window.location.pathname)
  }

  return (
    <div>
      <header>
        <strong>WebScoop React SPA fixture</strong>
        <nav>
          <a href="/" onClick={(event) => navigate(event, '/')}>Home</a>
          {' · '}
          <a href="/about" onClick={(event) => navigate(event, '/about')}>About</a>
        </nav>
      </header>
      <main>{pathname === '/about' ? <AboutPage /> : <HomePage />}</main>
    </div>
  )
}

createRoot(document.getElementById('root')).render(<App />)
