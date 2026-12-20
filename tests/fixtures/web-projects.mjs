// Small C# and PHP projects whose calls can be checked by hand.

export const csharpProject = {
  'Shop.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0" /></ItemGroup></Project>\n',
  'Usings.cs': 'global using Shop.Models;\n',
  'Models/Order.cs': `namespace Shop.Models;

public class Line { public int Amount() => 1; }

[Table("orders")]
public partial class Order
{
    public int Id { get; set; }
    public List<Line> Lines { get; set; } = new();
    public int Total() => Lines.Select(l => l.Amount()).Sum();
    public int Total(int discount, int extra = 0) => Total() - discount - extra;
}
`,
  'Models/Order.Display.cs': `namespace Shop.Models;

public partial class Order
{
    public string Show() { return Total().ToString(); }
}
`,
  'Data/ShopContext.cs': `using Microsoft.EntityFrameworkCore;

namespace Shop.Data;

public class ShopContext : DbContext
{
    public DbSet<Order> Orders { get; set; }
}
`,
  'Services/IOrderService.cs': `namespace Shop.Services;

public interface IOrderService
{
    Task<Order?> FindAsync(int id);
    void Close(Order order);
}
`,
  'Services/OrderService.cs': `using Shop.Data;

namespace Shop.Services;

public record OrderClosed(int Id);

public class OrderService : IOrderService
{
    private readonly ShopContext _context;
    private readonly IMediator _mediator;

    public OrderService(ShopContext context, IMediator mediator) { _context = context; _mediator = mediator; }

    public async Task<Order?> FindAsync(int id)
    {
        var order = await _context.Orders.FirstOrDefaultAsync(o => o.Id == id);
        order?.Show();
        return order;
    }

    public void Close(Order order)
    {
        if (order.Total(5) > 0 && Check(order)) _mediator.Publish(new OrderClosed(order.Id));
    }

    private static bool Check(Order order) => order.Total() > 0;
}

public class ClosedHandler : INotificationHandler<OrderClosed>
{
    public Task Handle(OrderClosed closed, CancellationToken token) => Task.CompletedTask;
}
`,
  'Controllers/OrdersController.cs': `using Microsoft.AspNetCore.Mvc;
using Shop.Services;

namespace Shop.Controllers;

[ApiController]
[Route("api/[controller]")]
public class OrdersController(IOrderService orders) : ControllerBase
{
    [HttpGet("{id:int}")]
    [Authorize]
    public async Task<ActionResult<Order>> Get(int id)
    {
        var order = await orders.FindAsync(id);
        if (order is null) return NotFound();
        foreach (var line in order.Lines) line.Amount();
        return Ok(order.Show());
    }

    [HttpDelete("{id}")]
    public void Delete(int id) => orders.Close(new Order());
}
`,
  'Endpoints.cs': `using Shop.Services;

namespace Shop;

public static class Endpoints
{
    public static IServiceCollection AddShop(this IServiceCollection services) => services.AddScoped<IOrderService, OrderService>();

    public static void MapReports(this RouteGroupBuilder group)
    {
        group.MapGet("/daily", Daily);
    }

    private static int Daily(IOrderService orders) => 1;
}
`,
  'Program.cs': `using Shop;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddShop();
var app = builder.Build();
app.MapGet("/health", () => "ok");
var reports = app.MapGroup("/reports").WithTags("reports");
reports.MapReports();
app.Run();
`,
};

export const phpProject = {
  'composer.json': '{"name":"shop/app","autoload":{"psr-4":{"App\\\\":"app/"}},"require":{"laravel/framework":"^11.0"}}',
  'app/Models/Order.php': `<?php

namespace App\\Models;

use App\\Concerns\\HasTotal;
use Illuminate\\Database\\Eloquent\\Model;

class Order extends Model
{
    use HasTotal;

    protected $fillable = ['total'];

    public function close(): self { $this->touchAll(); return $this; }

    private function touchAll(): void {}
}
`,
  'app/Concerns/HasTotal.php': `<?php

namespace App\\Concerns;

trait HasTotal
{
    public function total(): int { return 1; }
}
`,
  'app/Repositories/OrderRepository.php': `<?php

namespace App\\Repositories;

use App\\Models\\Order;

interface OrderRepository
{
    public function find(int $id): ?Order;

    /** @return Order[] */
    public function open(): array;
}
`,
  'app/Repositories/EloquentOrderRepository.php': `<?php

namespace App\\Repositories;

use App\\Models\\Order;

final class EloquentOrderRepository implements OrderRepository
{
    public function find(int $id): ?Order
    {
        $order = Order::where('id', $id)->first();
        $order->close();
        return $order;
    }

    public function open(): array { return Order::query()->get()->all(); }
}
`,
  'app/Services/OrderService.php': `<?php

namespace App\\Services;

use App\\Models\\{Order, Customer as Buyer};
use App\\Repositories\\OrderRepository;

class OrderService
{
    /** @var Buyer */
    private $buyer;

    public function __construct(private readonly OrderRepository $orders, Mailer $mailer)
    {
        $this->mailer = $mailer;
    }

    public function close(int $id): int
    {
        $order = $this->orders->find($id)->close();
        foreach ($this->orders->open() as $other) {
            $other->total();
        }
        $this->mailer->send($order);
        array_map(fn (Order $o) => $o->total(), []);
        $this->buyer->greet();
        return cents($order->total());
    }
}
`,
  'app/Services/Mailer.php': `<?php

namespace App\\Services;

class Mailer
{
    public static function make(): static { return new static(); }

    public function send(object $what): void {}
}
`,
  'app/Models/Customer.php': `<?php

namespace App\\Models;

class Customer
{
    public function greet(): void { \\App\\Services\\Mailer::make()->send($this); }
}
`,
  'app/helpers.php': `<?php

function cents(int $amount): int { return $amount * 100; }
`,
  'app/Http/Controllers/OrderController.php': `<?php

namespace App\\Http\\Controllers;

use App\\Services\\OrderService;

class OrderController extends Controller
{
    public function close(OrderService $service, int $id)
    {
        app(OrderService::class)->close($id);
        return $service->close($id);
    }
}
`,
  'routes/api.php': `<?php

use App\\Http\\Controllers\\OrderController;
use Illuminate\\Support\\Facades\\Route;

Route::post('/orders/{id}/close', [OrderController::class, 'close']);
`,
};
