import { useEffect } from 'preact/hooks';
import { useState as usePreactState } from 'preact/hooks';

export interface ShoppingItem {
  id: string;
  name: string;
  purchased: boolean;
}

export function ShoppingList() {
  const [items, setItems] = usePreactState<ShoppingItem[]>(() => {
    const stored = localStorage.getItem('shoppingList');
    return stored ? JSON.parse(stored) : [];
  });
  const [newItem, setNewItem] = usePreactState('');

  // Save to localStorage whenever items change
  useEffect(() => {
    localStorage.setItem('shoppingList', JSON.stringify(items));
  }, [items]);

  const addItem = () => {
    const trimmed = newItem.trim();
    if (!trimmed) return;
    const newItemObj: ShoppingItem = {
      id: Date.now().toString(),
      name: trimmed,
      purchased: false,
    };
    setItems([...items, newItemObj]);
    setNewItem('');
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') addItem();
  };

  const togglePurchased = (id: string) => {
    setItems(
      items.map((item) =>
        item.id === id ? { ...item, purchased: !item.purchased } : item
      )
    );
  };

  const removeItem = (id: string) => {
    setItems(items.filter((item) => item.id !== id));
  };

  return (
    <div class="shopping-list-wrapper">
      <header class="shopping-list-header">
        <h1>Einkaufsliste</h1>
        <form class="add-item-form" onSubmit={(e) => { e.preventDefault(); addItem(); }}>
          <input
            type="text"
            value={newItem}
            onInput={(e) => setNewItem((e.target as HTMLInputElement).value)}
            onKeyDown={handleKeyDown}
            placeholder="Neuer Artikel..."
            aria-label="Neuen Artikel eingeben"
            autoComplete="off"
          />
          <button type="submit" class="add-btn">Hinzufügen</button>
        </form>
      </header>

      <section class="items-section">
        {items.length === 0 && <p class="empty-state">Keine Artikel in der Liste.</p>}
        <ul class="items-list">
          {items.map((item) => (
            <li
              key={item.id}
              class={`item ${item.purchased ? 'purchased' : ''}`}
            >
              <label class="item-label">
                <input
                  type="checkbox"
                  checked={item.purchased}
                  onChange={() => togglePurchased(item.id)}
                  aria-label={`${item.name} gekauft setzen`}
                />
                <span>{item.name}</span>
              </label>
              <button
                class="remove-btn"
                onClick={() => removeItem(item.id)}
                aria-label={`${item.name} entfernen`}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export const shoppingListStyles = `
    .shopping-list-wrapper {
      max-width: 100%;
      margin: 0 auto;
      padding: 1rem;
      font-family: system-ui, -apple-system, sans-serif;
      min-height: 100vh;
      box-sizing: border-box;
    }

    .shopping-list-header {
      display: flex;
      flex-direction: column;
      gap: 1rem;
      align-items: stretch;
      margin-bottom: 1.5rem;
    }

    .shopping-list-header h1 {
      margin: 0;
      font-size: 1.5rem;
      color: #333;
      text-align: center;
    }

    .add-item-form {
      display: flex;
      gap: 0.5rem;
    }

    .add-item-form input {
      flex: 1;
      padding: 0.75rem 1rem;
      border: 1px solid #ddd;
      border-radius: 8px;
      font-size: 1rem;
      font-family: inherit;
    }

    .add-item-form input:focus {
      outline: none;
      border-color: #28a745;
      box-shadow: 0 0 0 3px rgba(40, 167, 69, 0.15);
    }

    .add-btn {
      background: #28a745;
      color: white;
      border: none;
      padding: 0.75rem 1.5rem;
      border-radius: 8px;
      font-size: 1rem;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.2s, transform 0.1s;
      white-space: nowrap;
    }

    .add-btn:hover {
      background: #218838;
    }

    .add-btn:active {
      transform: scale(0.98);
    }

    .empty-state {
      text-align: center;
      color: #666;
      font-size: 1rem;
      margin: 3rem 0;
      padding: 2rem;
    }

    .items-section {
      background: #fff;
      border-radius: 12px;
      padding: 0.5rem;
      box-shadow: 0 2px 8px rgba(0,0,0,0.08);
    }

    .items-list {
      list-style: none;
      padding: 0;
      margin: 0;
    }

    .items-list .item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 1rem;
      border-bottom: 1px solid #f0f0f0;
      font-size: 1rem;
      background: #fff;
      border-radius: 8px;
      margin: 0.5rem;
      transition: background 0.15s;
    }

    .items-list .item:last-child {
      border-bottom: none;
    }

    .items-list .item:active {
      background: #f8f9fa;
    }

    .items-list .item.purchased .item-label {
      text-decoration: line-through;
      color: #999;
    }

    .items-list .item.purchased .item-label span {
      color: #999;
    }

    .items-list .item-label {
      display: flex;
      align-items: center;
      flex: 1;
      margin-right: 1rem;
      min-width: 0;
    }

    .items-list .item-label input {
      margin-right: 1rem;
      transform: scale(1.3);
      accent-color: #28a745;
      flex-shrink: 0;
    }

    .items-list .item-label span {
      word-break: break-word;
      line-height: 1.4;
    }

    .items-list .remove-btn {
      background: none;
      border: none;
      color: #dc3545;
      font-size: 1.5rem;
      cursor: pointer;
      padding: 0.5rem;
      line-height: 1;
      border-radius: 50%;
      transition: background 0.15s, color 0.15s;
      flex-shrink: 0;
    }

    .items-list .remove-btn:hover {
      background: rgba(220, 53, 69, 0.1);
      color: #a71d2a;
    }

    .items-list .remove-btn:active {
      background: rgba(220, 53, 69, 0.2);
    }

    /* Mobile first - already optimized for mobile */
    
    /* Tablet and up */
    @media (min-width: 640px) {
      .shopping-list-wrapper {
        max-width: 520px;
        padding: 1.5rem;
      }
      
      .shopping-list-header {
        flex-direction: row;
        justify-content: space-between;
        align-items: center;
      }
      
      .shopping-list-header h1 {
        text-align: left;
      }
      
      .add-item-form {
        max-width: 300px;
      }
    }

    @media (min-width: 768px) {
      .shopping-list-wrapper {
        max-width: 600px;
        padding: 2rem;
      }
      
      .items-list .item {
        padding: 1rem 1.5rem;
        margin: 0.5rem 1rem;
      }
    }

    @media (min-width: 1024px) {
      .shopping-list-wrapper {
        max-width: 680px;
        padding: 2.5rem 2rem;
      }
      
      .shopping-list-header h1 {
        font-size: 1.75rem;
      }
      
      .items-list .item {
        font-size: 1.05rem;
        padding: 1rem 1.5rem;
      }
    }

    /* iPhone-specific optimizations */
    @media (max-width: 480px) {
      .shopping-list-wrapper {
        padding: 0.75rem;
        padding-bottom: calc(0.75rem + env(safe-area-inset-bottom));
      }
      
      .add-btn {
        padding: 0.75rem 1rem;
        font-size: 0.95rem;
      }
      
      .add-item-form input {
        padding: 0.75rem;
        font-size: 1rem; /* Prevents zoom on iOS */
      }
      
      .items-list .item {
        padding: 0.875rem;
        margin: 0.375rem;
      }
      
      .items-list .item-label input {
        transform: scale(1.25);
      }
    }

    /* Landscape phone */
    @media (max-height: 500px) and (orientation: landscape) {
      .shopping-list-wrapper {
        padding-top: 0.5rem;
        padding-bottom: 0.5rem;
      }
      
      .shopping-list-header {
        margin-bottom: 1rem;
      }
      
      .empty-state {
        margin: 1.5rem 0;
        padding: 1rem;
      }
    }

    /* Dark mode support */
    @media (prefers-color-scheme: dark) {
      .shopping-list-wrapper {
        color: #e0e0e0;
      }
      
      .shopping-list-header h1 {
        color: #fff;
      }
      
      .items-section {
        background: #1e1e1e;
        box-shadow: 0 2px 8px rgba(0,0,0,0.3);
      }
      
      .items-list .item {
        background: #252525;
        border-bottom-color: #333;
      }
      
      .items-list .item:active {
        background: #2d2d2d;
      }
      
      .items-list .item.purchased .item-label {
        color: #888;
      }
      
      .items-list .item.purchased .item-label span {
        color: #888;
      }
      
      .add-item-form input {
        background: #2d2d2d;
        border-color: #444;
        color: #e0e0e0;
      }
      
      .add-item-form input:focus {
        border-color: #28a745;
      }
      
      .empty-state {
        color: #888;
      }
      
      .items-list .remove-btn:hover {
        background: rgba(220, 53, 69, 0.2);
      }
    }
  `;