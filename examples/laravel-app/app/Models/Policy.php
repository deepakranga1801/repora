<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class Policy extends Model
{
    protected $fillable = ['proposal_id', 'number', 'documents_sent'];
    public function proposal() { return $this->belongsTo(Proposal::class); }
}
