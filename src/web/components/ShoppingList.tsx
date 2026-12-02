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