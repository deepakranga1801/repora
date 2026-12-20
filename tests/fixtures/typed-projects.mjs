// Small multi-file projects in Python, Java and Go. Each has traps that text matching falls for:
// same method names on different types, one variable name with two types, interfaces, overloads, code in comments.

export const javaProject = {
  'pom.xml': '<project><artifactId>shop</artifactId><dependencies><dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>',
  'src/main/java/com/shop/App.java': `package com.shop;
import org.springframework.boot.SpringApplication;
public class App {
  public static void main(String[] args) { SpringApplication.run(App.class, args); }
}
`,
  'src/main/java/com/shop/web/OrderController.java': `package com.shop.web;

import com.shop.service.OrderService;
import com.shop.model.Order;
import com.shop.audit.*;
import static com.shop.util.Money.round;
import org.springframework.web.bind.annotation.*;

/** See @GetMapping("/not-a-route") and deleteEverything(). */
@RestController
@RequestMapping(Api.BASE + "/orders")
public class OrderController {
  private final OrderService orders;
  private final AuditLog audit;

  public OrderController(OrderService orders, AuditLog audit) {
    this.orders = orders;
    this.audit = audit;
  }

  @GetMapping({"", "/all"})
  public List<Order> list() {
    return orders.findAll();
  }

  @GetMapping("/{id:[0-9]+}")
  @PreAuthorize("hasRole('USER')")
  public Order get(@PathVariable Long id) {
    audit.write("read");
    return orders.find(id).orElseThrow(() -> new OrderNotFound(id));
  }

  @RequestMapping(value = "/{id}/total", method = {RequestMethod.GET, RequestMethod.POST})
  public long total(@PathVariable Long id) {
    var order = orders.find(id).get();
    return round(order.total());
  }
}

class OrderNotFound extends RuntimeException {
  OrderNotFound(Long id) { super("order " + id); }
}

interface Api { String BASE = "/api"; }
`,
  'src/main/java/com/shop/service/OrderService.java': `package com.shop.service;

import com.shop.model.Order;
import com.shop.model.Customer;
import com.shop.repo.OrderRepository;
import com.shop.audit.AuditLog;
import com.shop.pay.PaymentGateway;
import com.shop.pay.Notifier;

@Service
public class OrderService {
  @Autowired private OrderRepository repo;
  @Autowired private PaymentGateway gateway;
  @Autowired private Notifier notifier;
  private final RestTemplate rest = new RestTemplate();

  public List<Order> findAll() { return repo.findAll(); }
  public Optional<Order> find(Long id) { return repo.findActive(id); }

  public void settle(List<Order> open) {
    open.stream().filter(o -> o.isOpen()).forEach(o -> o.close());
    for (Order item : open) {
      gateway.charge(item.total());
      notifier.send("settled");
    }
    rest.postForObject("https://ledger.example.com/entries/" + open.size(), null, String.class);
  }

  public void rename(Customer item) { item.close(); log(item.name()); log(1); }
  private void log(String text) { }
  private void log(int number) { }

  @Scheduled(cron = "0 0 * * * *")
  void nightly() {
    Runnable job = new Runnable() { public void run() { settle(findAll()); } };
    job.run();
  }
}
`,
  'src/main/java/com/shop/repo/OrderRepository.java': `package com.shop.repo;
import com.shop.model.Order;
public interface OrderRepository extends JpaRepository<Order, Long> {
  Optional<Order> findActive(Long id);
}
`,
  'src/main/java/com/shop/model/Order.java': `package com.shop.model;
@Entity @Table(name = "orders")
public class Order {
  @Id private Long id;
  @ManyToOne(fetch = FetchType.LAZY) private Customer customer;
  @OneToMany(mappedBy = "order") private List<Line> lines;
  private static final int MAX = 10;
  public long total() { return lines.stream().mapToLong(Line::amount).sum(); }
  public boolean isOpen() { return id != null && lines != null || customer == null; }
  public void close() { customer.name(); }
}
`,
  'src/main/java/com/shop/model/Customer.java': `package com.shop.model;
@Entity public class Customer { private String name; public String name() { return name; } public void close() { } }
`,
  'src/main/java/com/shop/model/Line.java': `package com.shop.model;
@Entity public class Line { private long amount; public long amount() { return amount; } }
`,
  'src/main/java/com/shop/audit/AuditLog.java': `package com.shop.audit;
public abstract class AuditLog { public void write(String what) { flush(); } protected abstract void flush(); }
`,
  'src/main/java/com/shop/pay/PaymentGateway.java': `package com.shop.pay;
public interface PaymentGateway { void charge(long cents); }
`,
  'src/main/java/com/shop/pay/CardGateway.java': `package com.shop.pay;
public class CardGateway implements PaymentGateway { @Override public void charge(long cents) { } }
`,
  'src/main/java/com/shop/pay/Notifier.java': `package com.shop.pay;
public interface Notifier { void send(String text); }
class MailNotifier implements Notifier { public void send(String text) { } }
class SmsNotifier implements Notifier { public void send(String text) { } }
`,
  'src/main/java/com/shop/util/Money.java': `package com.shop.util;
public final class Money { public static long round(long v) { return v; } }
`,
};

export const goProject = {
  'go.mod': 'module example.com/shop\n\ngo 1.22\n\nrequire github.com/go-chi/chi/v5 v5.0.0\n',
  'main.go': `package main

import (
	"net/http"

	"example.com/shop/internal/api"
	"example.com/shop/internal/store"
	"github.com/go-chi/chi/v5"
)

// r.Get("/not-a-route", nope)
func main() {
	db := store.Open("shop.db")
	orders := api.NewOrders(db)
	users := &api.Users{Store: db}
	r := chi.NewRouter()
	r.Use(api.RequireLogin)
	r.Get("/health", func(w http.ResponseWriter, req *http.Request) { w.WriteHeader(200) })
	r.Route("/api", func(r chi.Router) {
		r.Get("/orders", orders.List)
		r.With(api.RequireLogin).Post("/orders/{id:[0-9]+}", orders.Create)
		r.Route("/users", func(r chi.Router) {
			r.Get("/", users.List)
		})
	})
	http.ListenAndServe(":8080", r)
}
`,
  'internal/api/orders.go': `package api

import (
	"fmt"
	"net/http"

	"example.com/shop/internal/store"
)

type Orders struct {
	store *store.Store
	mailer Mailer
	pricer Pricer
}

func NewOrders(s *store.Store) *Orders { return &Orders{store: s, mailer: smtp{}} }

func (o *Orders) List(w http.ResponseWriter, r *http.Request) {
	list, err := o.store.Orders()
	if err != nil || len(list) == 0 {
		writeError(w, err)
		return
	}
	for _, item := range list {
		item.Total()
	}
	list[0].Customer.Greet()
}

func (o *Orders) Create(w http.ResponseWriter, r *http.Request) {
	order := &store.Order{}
	order.Total()
	o.mailer.Send("created")
	o.pricer.Price()
	http.Get(fmt.Sprintf("https://tax.example.com/rates/%s", r.URL.Path))
}
`,
  'internal/api/users.go': `package api

import (
	"net/http"

	"example.com/shop/internal/store"
)

type Users struct{ Store *store.Store }

func (u *Users) List(w http.ResponseWriter, r *http.Request) {
	item, _ := u.Store.Customer(1)
	item.Greet()
}

func RequireLogin(next http.Handler) http.Handler { return next }
`,
  'internal/api/support.go': `package api

import "net/http"

type Mailer interface{ Send(text string) error }
type smtp struct{}

func (smtp) Send(text string) error { return nil }

type Pricer interface{ Price() int }
type flat struct{}
type tiered struct{}

func (flat) Price() int   { return 1 }
func (tiered) Price() int { return 2 }

func writeError(w http.ResponseWriter, err error) {
	switch {
	case err != nil:
		w.WriteHeader(500)
	default:
		w.WriteHeader(404)
	}
}
`,
  'internal/store/store.go': `package store

import "gorm.io/gorm"

type (
	Customer struct {
		gorm.Model
		Name string
	}
	Order struct {
		gorm.Model
		CustomerID uint
		Customer   Customer
	}
)

type base struct{ path string }

func (b *base) Close() {}

type Store struct {
	base
	db *gorm.DB
}

func Open(path string) *Store { return &Store{base: base{path: path}} }

func (s *Store) Orders() ([]Order, error) {
	var found []Order
	s.db.Find(&found)
	s.Close()
	return found, nil
}

func (s *Store) Customer(id int) (*Customer, error) {
	var c Customer
	s.db.First(&c, id)
	return &c, nil
}
`,
  'internal/store/methods.go': `package store

func (o Order) Total() int     { return 1 }
func (c Customer) Greet()      {}
func (c *Customer) Total() int { return 0 }
`,
};

export const pythonProject = {
  'requirements.txt': 'fastapi\nsqlalchemy\nrequests\n',
  'shop/__init__.py': '',
  'shop/db.py': `from sqlalchemy.orm import Session

API = "/v1"

def get_db() -> Session:
    yield Session()
`,
  'shop/models.py': `from sqlalchemy import Column, Integer, ForeignKey
from sqlalchemy.orm import relationship, DeclarativeBase

class Base(DeclarativeBase): pass

class Customer(Base):
    __tablename__ = "customers"
    id = Column(Integer, primary_key=True)
    def close(self): pass

class Order(Base):
    __tablename__ = "orders"
    id = Column(Integer, primary_key=True)
    customer_id = Column(Integer, ForeignKey("customers.id"))
    customer: "Customer" = relationship("Customer")

    def close(self):
        """Calls eval('1') in a docstring, which is not a finding."""
        self.customer.close()
`,
  'shop/repo.py': `from __future__ import annotations
from typing import Optional
from .models import (
    Customer,  # the buyer
    Order as OrderModel,
)

class BaseRepo:
    def commit(self): self.db.commit()

class OrderRepo(BaseRepo):
    def __init__(self, db):
        self.db = db

    @classmethod
    def create(cls, db) -> "OrderRepo":
        return cls(db)

    def find(self, id: int) -> Optional[OrderModel]:
        return self.db.query(OrderModel).get(id)

    def open(self) -> list[OrderModel]:
        return self.db.query(OrderModel).all()

class CustomerRepo(BaseRepo):
    def find(self, id: int) -> Customer | None: ...
`,
  'shop/service.py': `import requests
import shop.repo
from shop.repo import OrderRepo, CustomerRepo
from shop import db as database

class OrderService:
    def __init__(self, repo: OrderRepo, customers=None):
        self.repo = repo
        self.customers = customers or CustomerRepo()
        self.cache = {}

    def settle(self, id):
        order = self.repo.find(id)
        order.close()
        for item in self.repo.open():
            item.close()
        self.repo.commit()
        self.cache.get(id)

    def rename(self, id):
        item = self.customers.find(id)
        item.close()
        requests.post(f"https://audit.example.com/customers/{id}")

    def either(self, flag, repo):
        thing = OrderRepo(None)
        if flag:
            thing = CustomerRepo()
        thing.find(1)
        repo.find(1)
        shop.repo.OrderRepo.create(None).find(2)
        database.get_db()

def service_for(db) -> OrderService:
    return OrderService(OrderRepo(db))
`,
  'shop/api.py': `from typing import Annotated
from fastapi import APIRouter, Depends, FastAPI
from .service import OrderService, service_for
from .db import API

app = FastAPI()
PREFIX = "/orders"
router = APIRouter(prefix=PREFIX)
Service = Annotated[OrderService, Depends(service_for)]

# @router.get("/not-a-route")
@router.post(
    "/{order_id}/settle",
    status_code=204,
)
async def settle(
    order_id: int,
    service: OrderService = Depends(service_for),
):
    service.settle(order_id)

@router.api_route("/{order_id}/name", methods=["PUT", "PATCH"])
def rename(order_id: int, service=Depends(service_for)):
    service.rename(order_id)

app.include_router(router, prefix="/api")
`,
};
