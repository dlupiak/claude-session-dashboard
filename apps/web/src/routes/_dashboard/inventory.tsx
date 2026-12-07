import { createFileRoute, Link } from '@tanstack/react-router'
import { z } from 'zod'
import { GlobalInventoryView } from '@/features/inventory/GlobalInventoryView'
import { ProjectInventoryView } from '@/features/inventory/ProjectInventoryView'

const inventorySearchSchema = z.object({
  project: z.string().optional().catch(undefined),
  n: z.number().int().min(1).max(100).optional().catch(undefined),
})

export const Route = createFileRoute('/_dashboard/inventory')({
  validateSearch: inventorySearchSchema,
  component: InventoryPage,
})

function InventoryPage() {
  const { project, n = 20 } = Route.useSearch()
  const navigate = Route.useNavigate()

  return (
    <div>
      {project && (
        <Link to="/inventory" className="text-xs text-gray-500 hover:text-gray-300">
          &larr; All projects
        </Link>
      )}
      <h1 className="text-2xl font-bold text-gray-100">Inventory</h1>
      <p className="mt-1 text-sm text-gray-400">Skills, agents and MCP servers: where they are configured and when they were used</p>
      <div className="mt-6">
        {project ? (
          <ProjectInventoryView
            projectPath={project}
            n={n}
            onChangeN={(next) => navigate({ search: (prev) => ({ ...prev, n: next }) })}
          />
        ) : (
          <GlobalInventoryView onSelectProject={(p) => navigate({ search: { project: p } })} />
        )}
      </div>
    </div>
  )
}
