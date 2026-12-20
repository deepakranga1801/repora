<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class Inquiry extends Model
{
    protected $fillable = ['email', 'product', 'age'];
    public function quotations() { return $this->hasMany(Quotation::class); }
}
