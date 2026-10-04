import { useState } from 'react'
import Badge from '../components/common/Badge.jsx'
import Button from '../components/common/Button.jsx'
import {
  EmptyState,
  LoadingIndicator,
  Skeleton,
  Toast,
} from '../components/common/Feedback.jsx'
import {
  Checkbox,
  Input,
  Select,
  Toggle,
} from '../components/common/FormControls.jsx'
import {
  ConfirmDialog,
  Drawer,
  Modal,
} from '../components/common/Overlays.jsx'
import Pagination from '../components/common/Pagination.jsx'

function ComponentPreviewPage() {
  const [checked, setChecked] = useState(false)
  const [enabled, setEnabled] = useState(true)
  const [modalOpen, setModalOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [toastVisible, setToastVisible] = useState(true)
  const [page, setPage] = useState(3)

  return (
    <main className="component-preview container stack">
      <header className="component-preview__intro stack">
        <p className="eyebrow">Development preview</p>
        <h1>Special Finds base components</h1>
        <p className="text-muted">
          A focused reference for shared controls, feedback, and overlays.
        </p>
      </header>

      <div className="component-preview__grid">
        <section className="component-preview__section">
          <h2>Buttons</h2>
          <div className="cluster">
            <Button>Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="danger">Danger</Button>
            <Button disabled>Disabled</Button>
            <Button loading>Save changes</Button>
          </div>
        </section>

        <section className="component-preview__section">
          <h2>Fields</h2>
          <Input
            label="Email address"
            type="email"
            placeholder="name@example.com"
            helperText="Used for order updates."
          />
          <Input
            label="Example field"
            defaultValue="Invalid value"
            error="This field demonstrates the error state."
          />
          <Select label="Example select" defaultValue="two">
            <option value="one">Option one</option>
            <option value="two">Option two</option>
            <option value="three">Option three</option>
          </Select>
        </section>

        <section className="component-preview__section">
          <h2>Choices</h2>
          <Checkbox
            label="Example checkbox"
            description="Demonstrates the checkbox control state."
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
          />
          <Toggle
            label="Example toggle"
            description="Demonstrates the toggle control state."
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
        </section>

        <section className="component-preview__section">
          <h2>Badges</h2>
          <div className="cluster">
            <Badge>Neutral</Badge>
            <Badge tone="brand">Brand</Badge>
            <Badge tone="success">Success</Badge>
            <Badge tone="warning">Warning</Badge>
            <Badge tone="error">Error</Badge>
            <Badge tone="new-arrival">New arrival</Badge>
          </div>
        </section>

        <section className="component-preview__section">
          <h2>Overlays</h2>
          <div className="cluster">
            <Button onClick={() => setModalOpen(true)}>Open modal</Button>
            <Button variant="secondary" onClick={() => setDrawerOpen(true)}>
              Open drawer
            </Button>
            <Button variant="danger" onClick={() => setConfirmOpen(true)}>
              Open confirmation
            </Button>
          </div>
          <Modal
            open={modalOpen}
            onClose={() => setModalOpen(false)}
            title="Modal foundation"
            actions={
              <Button onClick={() => setModalOpen(false)}>Done</Button>
            }
          >
            <p>Modal content scrolls safely and remains keyboard accessible.</p>
          </Modal>
          <Drawer
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            title="Drawer foundation"
          >
            <div className="stack">
              <p>The drawer uses the same controlled dialog behavior.</p>
              <Input label="Focusable field" placeholder="Try tabbing here" />
            </div>
          </Drawer>
          <ConfirmDialog
            open={confirmOpen}
            onCancel={() => setConfirmOpen(false)}
            onConfirm={() => setConfirmOpen(false)}
            title="Remove this item?"
            message="This preview action does not change any project data."
            confirmLabel="Remove"
            danger
          />
        </section>

        <section className="component-preview__section">
          <h2>Toast</h2>
          {toastVisible ? (
            <Toast
              tone="success"
              title="Changes saved"
              onDismiss={() => setToastVisible(false)}
            >
              The preview notification is presentational only.
            </Toast>
          ) : (
            <Button variant="secondary" onClick={() => setToastVisible(true)}>
              Show toast
            </Button>
          )}
        </section>

        <section className="component-preview__section">
          <h2>Pagination</h2>
          <Pagination page={page} totalPages={6} onPageChange={setPage} />
        </section>

        <section className="component-preview__section">
          <h2>Empty state</h2>
          <EmptyState
            title="Nothing here yet"
            description="Add content when this area gains a real workflow."
            action={<Button variant="secondary">Example action</Button>}
          />
        </section>

        <section className="component-preview__section">
          <h2>Loading</h2>
          <LoadingIndicator label="Loading products" />
          <div className="component-preview__skeletons">
            <Skeleton variant="circle" />
            <Skeleton />
            <Skeleton />
            <Skeleton variant="block" />
          </div>
        </section>
      </div>
    </main>
  )
}

export default ComponentPreviewPage
