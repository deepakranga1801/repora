// Small Rust, C++ and C projects whose calls can be checked by hand.

export const rustProject = {
  'Cargo.toml': '[workspace]\nmembers = ["app", "shop-core"]\n',
  'app/Cargo.toml': '[package]\nname = "app"\nversion = "0.1.0"\n\n[dependencies]\naxum = "0.7"\nserde = { version = "1", features = ["derive"] }\nshop-core = { path = "../shop-core" }\n',
  'shop-core/Cargo.toml': '[package]\nname = "shop-core"\nversion = "0.1.0"\n',
  'shop-core/src/lib.rs': `pub mod money;
pub use self::money::Money;

pub fn round(value: Money) -> Money { value.to_cents() }
`,
  'shop-core/src/money.rs': `/// An amount of money.
pub struct Money { pub cents: i64 }

impl Money {
    pub fn new(cents: i64) -> Self { Money { cents } }
    pub fn to_cents(self) -> Self { Self::new(self.cents) }
}
`,
  'app/src/main.rs': `mod orders;
mod store;

use axum::{routing::get, Router};
use std::sync::Arc;
use crate::store::{MemoryStore, Store};

async fn health() -> &'static str { "ok" }

#[tokio::main]
async fn main() {
    let store: Arc<dyn Store> = Arc::new(MemoryStore::new());
    let api = Router::new().nest("/orders", orders::router(store));
    let app = Router::new().route("/health", get(health)).nest("/api", api);
    axum::serve(listener(), app).await.unwrap();
}

fn listener() -> u8 { 0 }
`,
  'app/src/store.rs': `use std::collections::HashMap;
use crate::orders::model::Order;

pub trait Store {
    fn find(&self, id: u64) -> Option<Order>;
    fn exists(&self, id: u64) -> bool { self.find(id).is_some() }
}

pub struct MemoryStore { orders: HashMap<u64, Order> }

impl MemoryStore {
    pub fn new() -> Self { MemoryStore { orders: HashMap::new() } }
}

impl Store for MemoryStore {
    fn find(&self, id: u64) -> Option<Order> { self.orders.get(&id).cloned() }
}
`,
  'app/src/orders/mod.rs': `pub mod model;
mod handlers;

use std::sync::Arc;
use axum::{routing::{get, post}, Router};
use crate::store::Store;

pub fn router(store: Arc<dyn Store>) -> Router {
    Router::new()
        .route("/", get(handlers::list).post(handlers::create))
        .route("/{id}", get(handlers::show))
        .with_state(store)
}
`,
  'app/src/orders/model.rs': `use shop_core::Money;

#[derive(Clone)]
pub struct Order { pub id: u64, pub total: Money, lines: Vec<Line> }

#[derive(Clone)]
pub struct Line { amount: i64 }

impl Line {
    fn cents(&self) -> i64 { self.amount }
}

impl Order {
    pub fn sum(&self) -> i64 { self.lines.iter().map(|l| l.cents()).sum() }
    pub fn rounded(self) -> Money { shop_core::round(self.total) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sums() {
        let order = Order { id: 1, total: Money::new(3), lines: vec![] };
        assert_eq!(order.sum(), 0);
    }
}
`,
  'app/src/orders/handlers.rs': `use std::sync::Arc;
use axum::extract::{Path, State};
use super::model::Order;
use crate::store::Store;

pub async fn list() -> String { String::new() }
pub async fn create() -> String { String::new() }

pub async fn show(State(store): State<Arc<dyn Store>>, Path(id): Path<u64>) -> String {
    if let Some(order) = store.find(id) {
        order.sum();
    }
    match store.find(id) {
        Some(found) => { found.rounded(); }
        None => {}
    }
    load(&store, id).unwrap().sum().to_string()
}

fn load<S: Store + ?Sized>(store: &S, id: u64) -> Result<Order, String> {
    let order = store.find(id).ok_or("missing")?;
    Ok(order)
}
`,
};

export const cppProject = {
  'CMakeLists.txt': 'project(shop)\n',
  'include/shop/order.h': `#pragma once
#include <memory>
#include <string>
#include <vector>
#include "shop/store.h"

namespace shop {

class Line {
 public:
  int amount() const { return amount_; }
 private:
  int amount_ = 0;
};

// An order of one customer.
class Order : public Entity {
 public:
  explicit Order(int id);
  int total() const;
  int total(int discount) const;
  void save(Store& store);
  static std::unique_ptr<Order> create(int id);

 private:
  std::vector<Line> lines_;
};

int round_up(int cents);

}  // namespace shop
`,
  'include/shop/store.h': `#pragma once

namespace shop {

class Order;

class Entity {
 public:
  int id() const { return id_; }
 protected:
  int id_ = 0;
};

class Store {
 public:
  virtual ~Store() = default;
  virtual void put(const Order& order) = 0;
};

}
`,
  'src/order.cpp': `#include "shop/order.h"

namespace shop {

static int helper(int x) { return x; }

Order::Order(int id) { id_ = id; }

int Order::total() const {
  int sum = 0;
  for (const auto& line : lines_) sum += line.amount();
  return helper(round_up(sum));
}

int Order::total(int discount) const { return total() - discount; }

void Order::save(Store& store) {
  if (id() > 0 && total(5) > 0) store.put(*this);
}

std::unique_ptr<Order> Order::create(int id) { return std::make_unique<Order>(id); }

}
`,
  'src/memory_store.cpp': `#include "shop/store.h"
#include "shop/order.h"

namespace shop {

class MemoryStore : public Store {
 public:
  void put(const Order& order) override { order.total(); }
};

int round_up(int cents) { return cents; }

}
`,
  'src/main.cpp': `#include "shop/order.h"

static int helper(int x) { return x * 2; }

int main() {
  auto order = shop::Order::create(helper(1));
  order->total(3);
  shop::Order copy(2);
  copy.id();
  return shop::round_up(1);
}
`,
};

export const cProject = {
  'Makefile': 'all: list.o main.o\n',
  'list.h': `#ifndef LIST_H
#define LIST_H
#ifdef __cplusplus
extern "C" {
#endif

typedef struct node {
  struct node *next;
  int value;
} node_t;

node_t *list_push(node_t *head, int value);
int list_sum(const node_t *head);
void platform_init(void);

#ifdef __cplusplus
}
#endif
#endif
`,
  'list.c': `#include <stdlib.h>
#include "list.h"

static int check(int v) { return v; }

/* Adds a value at the front. */
node_t *list_push(node_t *head, int value) {
  node_t *n = malloc(sizeof *n);
  n->value = check(value);
  n->next = head;
  return n;
}

int list_sum(const node_t *head) { return head ? head->value + list_sum(head->next) : 0; }
`,
  'platform/linux/init.c': '#include "../../list.h"\nvoid platform_init(void) {}\n',
  'platform/win/init.c': '#include "../../list.h"\nvoid platform_init(void) {}\n',
  'main.c': `#include <stdio.h>
#include "list.h"

static int check(int v) { return v + 1; }
static void each(node_t *n, void (*visit)(int)) { visit(n->value); }
static void show(int v) { printf("%d\\n", v); }

int main(void) {
  node_t *list = list_push(NULL, check(1));
  platform_init();
  each(list, show);
  return list_sum(list);
}
`,
};
