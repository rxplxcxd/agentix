import { signal, useEffect, useState } from '@preact/signals';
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
    const newItem: ShoppingItem = {
      id: Date.now().toString(),
      name: trimmed,
      purchased: false,
    };
    setItems([...items, newItem]);
    setNewItem('');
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
        <button class="add-btn" onClick={addItem}>+ Artikel hinzufügen</button>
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
    max-width: 400px;
    margin: 2rem auto;
    padding: 0 1rem;
    font-family: system-ui, -apple-system, sans-serif;
  }

  .shopping-list-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 1.5rem;
  }

  .shopping-list-header h1 {
    margin: 0;
    font-size: 1.5rem;
    color: #333;
  }

  .add-btn {
    background: #28a745;
    color: white;
    border: none;
    padding: 0.5rem 1rem;
    border-radius: 4px;
    font-size: 0.875rem;
    cursor: pointer;
    transition: background 0.2s;
  }

  .add-btn:hover {
    background: #218838;
  }

  .empty-state {
    text-align: center;
    color: #666;
    font-size: 0.875rem;
    margin: 2rem 0;
  }

  .items-section {
    background: #fff;
    border-radius: 8px;
    padding: 1rem;
    box-shadow: 0 2px 4px rgba(0,0,0,0.05);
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
    padding: 0.75rem 0;
    border-bottom: 1px solid #eee;
    font-size: 0.875rem;
  }

  .items-list .item:last-child {
    border-bottom: none;
  }

  .items-list .item.purchased .item-label {
    text-decoration: line-through;
    color: #666;
  }

  .items-list .item-label {
    display: flex;
    align-items: center;
    flex: 1;
    margin-right: 0.75rem;
  }

  .items-list .item-label input {
    margin-right: 0.5rem;
    transform: scale(1.2);
  }

  .items-list .remove-btn {
    background: none;
    border: none;
    color: #dc3545;
    font-size: 1.2rem;
    cursor: pointer;
    padding: 0;
    line-height: 1;
  }

  .items-list .remove-btn:hover {
    color: #a71d2a;
  }

  /* Responsive: Mobile first */
  @media (min-width: 640px) {
    .shopping-list-wrapper {
      max-width: 460px;
    }
  }

  @media (min-width: 768px) {
    .shopping-list-wrapper {
      max-width: 540px;
    }
  }

  @media (min-width: 1024px) {
    .shopping-list-wrapper {
      max-width: 600px;
    }
  }
`;